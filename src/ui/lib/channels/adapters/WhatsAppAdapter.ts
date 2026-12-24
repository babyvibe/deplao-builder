/**
 * WhatsAppAdapter: ChannelAdapter of personal WhatsApp (Go bridge, 'wa:*' IPC through lib/whatsapp/waIpc).
 * Operations WhatsApp has no equivalent for answer tr('Kênh này chưa hỗ trợ').
 */
import { BaseChannelAdapter } from './BaseChannelAdapter';
import type {
  ActionResult, BlockParams, ConnectParams, DisconnectParams, EditParams, ForwardParams, GetMessagesParams, GetThreadsParams,
  GroupNameParams, HealthParams, HealthResult, MarkReadParams, MessagesResult, PollParams, ReactionParams, SendAttachmentParams,
  SendAttachmentsParams, SendMessageParams, SendVideoParams, ThreadsResult, TypingParams, UnsendParams,
} from './ChannelAdapter';
import { Channel } from '../../../../configs/channels/channelConfig';
import { tr } from '../../../../shared/i18n';
import ipc from '../../ipc';
import { isWaFailure, waIpc, type WaReplyArg, type WaResult } from '../../whatsapp/waIpc';

/** Reply target of a quote payload (JSON string from buildQuotePayload, or the object). The service reads the rest from the DB. */
function replyOf(quote: unknown, replyToMsgId?: string): WaReplyArg | undefined {
  let q: any = quote;
  if (typeof q === 'string' && q) {
    try { q = JSON.parse(q); } catch { q = null; }
  }
  const msgId = String(q?.msgId ?? q?.msg_id ?? replyToMsgId ?? '');
  if (!msgId) return undefined;
  const senderId = String(q?.uidFrom ?? q?.sender_id ?? q?.senderId ?? '');
  return { msgId, ...(senderId ? { senderId } : {}) };
}

function outcome(res: WaResult<any> | undefined): ActionResult {
  if (!res) return { success: false, error: tr('Kênh này chưa sẵn sàng') };
  if (isWaFailure(res)) return { success: false, error: res.error };
  const id = (res as any).messageId ?? (res as any).msgId;
  return { success: true, ...(id ? { msgId: String(id), messageId: String(id) } : {}) };
}

async function guard(fn: () => Promise<ActionResult>): Promise<ActionResult> {
  try { return await fn(); } catch (err: any) { return { success: false, error: err?.message || String(err) }; }
}

export class WhatsAppAdapter extends BaseChannelAdapter {
  readonly channel: Channel = 'whatsapp';

  protected notSupported(_action: string): ActionResult {
    return { success: false, error: tr('Kênh này chưa hỗ trợ') };
  }

  // ─── Sending ───────────────────────────────────────────────────────────

  async sendMessage(params: SendMessageParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.sendText({
      accountId: params.accountId, threadId: params.threadId, text: params.body,
      mentions: params.mentions, styles: params.options?.styles, replyTo: replyOf(params.quote),
      ...(params.options?.linkPreview ? { linkPreview: params.options.linkPreview } : {}),
      ...(params.options?.ephemeralSec ? { ephemeralSec: params.options.ephemeralSec } : {}),
    })));
  }

  async sendAttachment(params: SendAttachmentParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.sendMedia({
      accountId: params.accountId, threadId: params.threadId, filePath: params.filePath,
      kind: params.fileType === 'video_note' ? 'video' : params.fileType, caption: params.body || undefined,
      replyTo: replyOf(params.quote, params.replyToMsgId),
      ...(params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {}),
    })));
  }

  /** WhatsApp has no album message: the service sends separate media messages in order. */
  async sendAttachments(params: SendAttachmentsParams): Promise<ActionResult> {
    return guard(async () => {
      const res = await waIpc.sendAlbum({
        accountId: params.accountId, threadId: params.threadId, filePaths: params.filePaths,
        kind: params.fileType, caption: params.body || undefined, replyTo: replyOf(params.quote, params.replyToMsgId),
      });
      const base = outcome(res);
      return res && !isWaFailure(res) ? { ...base, ...({ messageIds: res.messageIds } as object) } : base;
    });
  }

  async sendVideo(params: SendVideoParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.sendMedia({
      accountId: params.accountId, threadId: params.threadId, filePath: params.filePath, kind: 'video',
      caption: params.body || undefined, durationSec: params.duration ? Math.round(params.duration / (params.duration > 1000 ? 1000 : 1)) : undefined,
      width: params.width, height: params.height, thumbPath: params.thumbPath,
      replyTo: replyOf(params.quote, params.replyToMsgId),
      ...(params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {}),
    })));
  }

  async createPoll(params: PollParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.sendPoll({
      accountId: params.accountId, threadId: params.threadId, question: params.question, options: params.options,
    })));
  }

  async sendLocation(params: { accountId: string; threadId: string; latitude: number; longitude: number; name?: string; address?: string }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.sendLocation(params)));
  }

  async sendContact(params: { accountId: string; threadId: string; contacts: Array<{ displayName: string; vcard: string }> }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.sendContact(params)));
  }

  async votePoll(params: { accountId: string; threadId: string; messageId: string; options: string[] }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.votePoll({ accountId: params.accountId, threadId: params.threadId, msgId: params.messageId, options: params.options })));
  }

  // ─── Actions on a message ──────────────────────────────────────────────

  async unsendMessage(params: UnsendParams): Promise<ActionResult> {
    if (!params.threadId) return { success: false, error: tr('Thiếu cuộc trò chuyện') };
    const threadId = params.threadId;
    return guard(async () => outcome(await waIpc.revokeMessage({ accountId: params.accountId, threadId, msgId: params.messageId })));
  }

  async addReaction(params: ReactionParams): Promise<ActionResult> {
    if (!params.threadId) return { success: false, error: tr('Thiếu cuộc trò chuyện') };
    const threadId = params.threadId;
    return guard(async () => outcome(await waIpc.react({
      accountId: params.accountId, threadId, msgId: params.messageId, emoji: params.action === 'remove' ? '' : params.emoji,
    })));
  }

  async editMessage(params: EditParams): Promise<ActionResult> {
    if (!params.threadId) return { success: false, error: tr('Thiếu cuộc trò chuyện') };
    const threadId = params.threadId;
    return guard(async () => outcome(await waIpc.editMessage({ accountId: params.accountId, threadId, msgId: params.messageId, text: params.text })));
  }

  async forwardMessage(params: ForwardParams): Promise<ActionResult> {
    if (!params.sourceThreadId) return { success: false, error: tr('Thiếu cuộc trò chuyện') };
    const threadId = params.sourceThreadId;
    return guard(async () => outcome(await waIpc.forwardMessage({
      accountId: params.accountId, threadId, msgId: params.messageId, targetThreadId: params.targetThreadId,
    })));
  }

  async pinMessage(params: { accountId: string; threadId: string; messageId: string; pin?: boolean; durationSec?: number }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.pinMessage({
      accountId: params.accountId, threadId: params.threadId, msgId: params.messageId, pin: params.pin, durationSec: params.durationSec,
    })));
  }

  async starMessage(params: { accountId: string; threadId: string; messageId: string; starred?: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.starMessage({
      accountId: params.accountId, threadId: params.threadId, msgId: params.messageId, starred: params.starred,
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

  /** Older messages: the phone sends them back as a history batch. */
  async loadMoreHistory(params: { accountId: string; threadId: string; count?: number }): Promise<ActionResult & { requested?: boolean }> {
    try {
      const res = await waIpc.loadMoreHistory(params);
      if (isWaFailure(res)) return { success: false, error: res?.error };
      return { success: true, requested: res.requested };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  async markAsRead(params: MarkReadParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.markRead({ accountId: params.accountId, threadId: params.threadId })));
  }

  async markAsUnread(params: { accountId: string; threadId: string; unread?: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.markUnread(params)));
  }

  async sendTyping(params: TypingParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.sendTyping({
      accountId: params.accountId, threadId: params.threadId, state: params.isTyping ? 'composing' : 'paused',
    })));
  }

  // ─── Chat settings ─────────────────────────────────────────────────────

  async archiveChat(params: { accountId: string; threadId: string; archive?: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.archiveChat(params)));
  }

  async pinChat(params: { accountId: string; threadId: string; pin?: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.pinChat(params)));
  }

  async muteChat(params: { accountId: string; threadId: string; mute?: boolean; durationSec?: number }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.muteChat(params)));
  }

  async setDisappearing(params: { accountId: string; threadId: string; seconds: number }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.setDisappearing(params)));
  }

  /** Deplao copy only by default; `deleteOnWhatsApp` also deletes the chat on the phone. */
  async deleteChat(params: { accountId: string; threadId: string; deleteOnWhatsApp?: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.deleteChat(params)));
  }

  // ─── Account ───────────────────────────────────────────────────────────

  async connectAccount(params: ConnectParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.connect({ accountId: params.accountId })));
  }

  async disconnectAccount(params: DisconnectParams): Promise<ActionResult> {
    return guard(async () => {
      const res = await ipc.login?.disconnectAccount(params.accountId);
      return { success: !!res?.success, error: res?.success ? undefined : res?.error };
    });
  }

  async checkHealth(params: HealthParams): Promise<HealthResult> {
    try {
      const res = await waIpc.getStatus({ accountId: params.accountId });
      if (isWaFailure(res)) return { success: false, alive: false, error: res.error };
      return { success: true, alive: !!res.status?.online, ...(res.status?.message ? { error: res.status.message } : {}) };
    } catch (err: any) {
      return { success: false, alive: false, error: err?.message || String(err) };
    }
  }

  // ─── People ────────────────────────────────────────────────────────────

  async blockUser(params: BlockParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.blockUser({ accountId: params.accountId, userId: params.userId })));
  }

  /** Opens a chat with a phone number (checked on WhatsApp first); the first message creates the chat on WhatsApp. */
  async startChat(params: { accountId: string; phone?: string; jid?: string }): Promise<ActionResult & { threadId?: string; displayName?: string; avatarUrl?: string }> {
    try {
      const res = await waIpc.startChat(params);
      if (isWaFailure(res)) return { success: false, error: res.error };
      return { success: true, threadId: res.threadId, displayName: res.displayName, avatarUrl: res.avatarUrl };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  async unblockUser(params: BlockParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.unblockUser({ accountId: params.accountId, userId: params.userId })));
  }

  // ─── Groups (same method names as the Telegram / Messenger adapters: GroupInfoPanel calls them) ──────

  async changeGroupName(params: GroupNameParams): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.updateGroup({ accountId: params.accountId, threadId: params.threadId, name: params.name })));
  }

  async getGroupInfo(params: { accountId: string; threadId: string }): Promise<ActionResult & { info?: any }> {
    try {
      const res = await waIpc.getGroupInfo(params);
      if (isWaFailure(res)) return { success: false, error: res.error };
      return { success: true, info: res.group };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  async addMember(params: { accountId: string; threadId: string; userId: string }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.updateGroupMembers({ accountId: params.accountId, threadId: params.threadId, action: 'add', participants: [params.userId] })));
  }

  async removeMember(params: { accountId: string; threadId: string; userId: string }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.updateGroupMembers({ accountId: params.accountId, threadId: params.threadId, action: 'remove', participants: [params.userId] })));
  }

  async promoteMember(params: { accountId: string; threadId: string; userId: string; isAdmin: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.updateGroupMembers({
      accountId: params.accountId, threadId: params.threadId, action: params.isAdmin ? 'promote' : 'demote', participants: [params.userId],
    })));
  }

  async leaveGroup(params: { accountId: string; threadId: string }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.leaveGroup(params)));
  }

  async exportInviteLink(params: { accountId: string; threadId: string; reset?: boolean }): Promise<ActionResult & { link?: string }> {
    try {
      const res = await waIpc.groupInviteLink(params);
      if (isWaFailure(res)) return { success: false, error: res.error };
      return { success: true, link: res.link };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  async setGroupAvatar(params: { accountId: string; threadId: string; photoPath: string }): Promise<ActionResult> {
    return guard(async () => outcome(await waIpc.updateGroup({ accountId: params.accountId, threadId: params.threadId, photoPath: params.photoPath })));
  }
}
