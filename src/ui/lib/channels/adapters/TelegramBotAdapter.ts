/**
 * TelegramBotAdapter.ts - Adapter for the Telegram Bot channel
 * Calls the telegram:* IPC to send messages, check health, etc.
 */

import { BaseChannelAdapter } from './BaseChannelAdapter';
import {
  ActionResult, SendMessageParams, SendAttachmentParams, SendAttachmentsParams, SendVideoParams,
  UnsendParams, ReactionParams, ConnectParams, HealthResult, HealthParams,
  ForwardParams, ForwardResult, EditParams, PollParams, GroupNameParams, BlockParams,
} from './ChannelAdapter';
import { isTelegramImagePath, quoteMsgId } from '../../../../shared/telegram/telegramAlbum';
import ipc from '../../ipc';
import { tr } from '../../../../shared/i18n';

/** Main answers `{ success, error }` itself; only a broken IPC call throws. */
async function groupCall<T extends { success: boolean; error?: string }>(call: () => Promise<T> | undefined): Promise<T> {
  try {
    return (await call()) ?? ({ success: false } as T);
  } catch (err: any) {
    return { success: false, error: err.message } as T;
  }
}

/** The quoted message, the way the bot calls take it; nothing for a message that answers none. */
function replyTarget(params: { quote?: string | null; replyToMsgId?: string }): { replyToMessageId?: string } {
  const replyToMessageId = params.replyToMsgId || quoteMsgId(params.quote);
  return replyToMessageId ? { replyToMessageId: String(replyToMessageId) } : {};
}

export class TelegramBotAdapter extends BaseChannelAdapter {
  readonly channel = 'telegram_bot' as const;

  async sendMessage(params: SendMessageParams): Promise<ActionResult> {
    try {
      const res = await ipc.telegram?.sendMessage({
        accountId: params.accountId,
        chatId: params.threadId,
        text: params.body,
        mentions: params.mentions,
        ...replyTarget(params),
      });
      return { success: res?.success ?? false, msgId: res?.messageId, messageId: res?.messageId, error: res?.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async sendAttachment(params: SendAttachmentParams): Promise<ActionResult> {
    try {
      const ext = (params.filePath || '').split('.').pop()?.toLowerCase() || '';
      // A caller that supplied fileType has already classified the source
      // message; infer from extension only for direct, unclassified uploads.
      const isVideo = params.fileType === 'video'
        || (!params.fileType && ['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext));
      const isAudio = params.fileType === 'audio'
        || (!params.fileType && ['mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(ext));

      const library = params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {};
      const reply = replyTarget(params);
      let res: any;
      if (params.fileType === 'sticker') {
        res = await (ipc.telegram as any)?.sendSticker({
          accountId: params.accountId, chatId: params.threadId, stickerPath: params.filePath, ...library,
        });
      } else if (params.fileType === 'voice') {
        res = await (ipc.telegram as any)?.sendVoice({
          accountId: params.accountId, chatId: params.threadId, voicePath: params.filePath, ...reply, ...library,
        });
      } else if (params.fileType === 'animation') {
        res = await (ipc.telegram as any)?.sendAnimation({
          accountId: params.accountId, chatId: params.threadId, animPath: params.filePath, ...library,
        });
      } else if (params.fileType === 'video_note') {
        res = await (ipc.telegram as any)?.sendVideoNote({
          accountId: params.accountId, chatId: params.threadId, videoPath: params.filePath, ...library,
        });
      } else if (isVideo) {
        res = await ipc.telegram?.sendVideo({
          accountId: params.accountId, chatId: params.threadId,
          videoPath: params.filePath, caption: params.body, ...reply, ...library,
        });
      } else if (isAudio) {
        res = await ipc.telegram?.sendAudio({
          accountId: params.accountId, chatId: params.threadId,
          audioPath: params.filePath, caption: params.body, ...reply, ...library,
        });
      } else {
        // Default: send as photo (image) or document (other files)
        // Respect an explicit document classification (e.g. SVG attachment).
        // Only infer an image from the extension when the caller did not state a type.
        const isImage = params.fileType === 'image'
          || (!params.fileType && ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext));
        if (isImage) {
          res = await ipc.telegram?.sendPhoto({
            accountId: params.accountId, chatId: params.threadId,
            photoPath: params.filePath, caption: params.body, ...reply, ...library,
          });
        } else {
          res = await ipc.telegram?.sendDocument({
            accountId: params.accountId, chatId: params.threadId,
            filePath: params.filePath, caption: params.body, ...reply, ...library,
          });
        }
      }
      return { success: res?.success ?? false, msgId: res?.messageId, messageId: res?.messageId, error: res?.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Several photos as ONE album (sendMediaGroup). Same reason as the user adapter: a photo per message
   * looked like spam. Non-image files keep the single-send path.
   */
  async sendAttachments(params: SendAttachmentsParams): Promise<ActionResult> {
    const files = (params.filePaths || []).filter(Boolean);
    if (files.length === 0) return { success: false, error: tr('Không có ảnh để gửi') };
    const onlyImages = (params.fileType ?? 'image') === 'image' && files.every(isTelegramImagePath);
    if (!onlyImages) return super.sendAttachments(params);
    try {
      const res = await (ipc.telegram as any)?.sendPhotoAlbum({
        accountId: params.accountId,
        chatId: params.threadId,
        photoPaths: files,
        caption: params.body,
        ...replyTarget(params),
      });
      return {
        success: res?.success ?? false,
        msgId: res?.messageId,
        messageId: res?.messageId,
        messageIds: res?.messageIds,
        error: res?.error,
      } as ActionResult;
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async sendVideo(params: SendVideoParams): Promise<ActionResult> {
    try {
      const res = await ipc.telegram?.sendVideo({
        accountId: params.accountId,
        chatId: params.threadId,
        videoPath: params.filePath,
        caption: params.body,
        ...replyTarget(params),
        ...(params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {}),
      });
      return { success: res?.success ?? false, msgId: res?.messageId, messageId: res?.messageId, error: res?.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async unsendMessage(params: UnsendParams): Promise<ActionResult> {
    try {
      const res = await ipc.telegram?.deleteMessage({
        accountId: params.accountId,
        chatId: params.threadId || '',
        messageId: params.messageId,
      });
      return { success: res?.success ?? false, error: res?.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async addReaction(params: ReactionParams): Promise<ActionResult> {
    try {
      const res = await ipc.telegram?.addReaction({
        accountId: params.accountId,
        chatId: params.threadId || '',
        messageId: params.messageId,
        emoji: params.emoji,
      });
      return { success: res?.success ?? false, error: res?.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async forwardMessage(params: ForwardParams): Promise<ForwardResult> {
    if (!params.sourceThreadId) {
      return { success: false, error: 'Telegram forward requires sourceThreadId.' };
    }
    try {
      const res = await ipc.telegram?.forwardMessage({
        accountId: params.accountId,
        chatId: params.targetThreadId,
        fromChatId: params.sourceThreadId,
        messageId: params.messageId,
        ...(params.messageIds?.length ? { messageIds: params.messageIds } : {}),
      });
      return { ...res, success: res?.success ?? false, msgId: res?.messageId };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async editMessage(params: EditParams): Promise<ActionResult> {
    try {
      // EditParams: accountId, messageId, text
      const res = await ipc.telegram?.editMessage({
        accountId: params.accountId,
        chatId: params.threadId || '',
        messageId: params.messageId,
        text: params.text,
      });
      return { success: res?.success ?? false, error: res?.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async createPoll(params: PollParams): Promise<ActionResult> {
    try {
      const res = await ipc.telegram?.sendPoll({
        accountId: params.accountId,
        chatId: params.threadId,
        question: params.question,
        options: params.options,
      });
      return { success: res?.success ?? false, msgId: res?.messageId, messageId: res?.messageId, error: res?.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  // ─── Group Management (same calls and answers as the personal account) ──

  async changeGroupName(params: GroupNameParams): Promise<ActionResult> {
    return groupCall(() => ipc.telegram?.editChatTitle({ accountId: params.accountId, chatId: params.threadId, title: params.name }));
  }

  async leaveGroup(params: { accountId: string; threadId: string }): Promise<ActionResult> {
    return groupCall(() => ipc.telegram?.leaveChat({ accountId: params.accountId, chatId: params.threadId }));
  }

  async removeMember(params: { accountId: string; threadId: string; userId: string }): Promise<ActionResult & { code?: string }> {
    return groupCall(() => ipc.telegram?.deleteChatUser({ accountId: params.accountId, chatId: params.threadId, userId: params.userId }));
  }

  async promoteMember(params: { accountId: string; threadId: string; userId: string; isAdmin: boolean }): Promise<ActionResult> {
    return groupCall(() => ipc.telegram?.setAdminRights({
      accountId: params.accountId, chatId: params.threadId, userId: params.userId, rights: params.isAdmin ? 'default' : null,
    }));
  }

  async getGroupInfo(params: { accountId: string; threadId: string }): Promise<ActionResult & { info?: any }> {
    return groupCall(() => ipc.telegram?.getGroupInfo({ accountId: params.accountId, chatId: params.threadId }));
  }

  /** Telegram lists only the admins to a bot; the other members come from the database (main saves whoever writes or joins). */
  async getGroupMembers(params: { accountId: string; threadId: string }): Promise<ActionResult & { members?: any[] }> {
    return groupCall(() => ipc.telegram?.getGroupMembers({ accountId: params.accountId, chatId: params.threadId }));
  }

  async setGroupAvatar(params: { accountId: string; threadId: string; photoPath: string }): Promise<ActionResult> {
    return groupCall(() => ipc.telegram?.editChatPhoto({ accountId: params.accountId, chatId: params.threadId, photoPath: params.photoPath }));
  }

  /** The bot's current main link (reading it does not replace it). */
  async getGroupLink(params: { accountId: string; threadId: string }): Promise<ActionResult & { link?: string }> {
    return groupCall(() => ipc.telegram?.exportChatInvite({ accountId: params.accountId, chatId: params.threadId }));
  }

  async connectAccount(params: ConnectParams): Promise<ActionResult> {
    try {
      // Get the botToken from accounts via IPC (already decrypted in the main process)
      let botToken = params.auth?.botToken || '';
      let botName = params.auth?.botName || '';
      if (!botToken) {
        try {
          const accountsRes = await (await import('../../ipc')).default.login?.getAccounts();
          const botAccount = accountsRes?.accounts?.find((a: any) =>
            a.zalo_id === params.accountId && a.channel === 'telegram_bot'
          );
          botToken = botAccount?.cookies || '';
          botName = botAccount?.full_name || '';
        } catch {}
      }
      if (!botToken) return { success: false, error: tr('Bot token không tồn tại. Vui lòng đăng nhập lại.') };
      const res = await ipc.telegram?.startBot({
        accountId: params.accountId,
        botToken,
        botUsername: botName,
        botFirstName: botName,
      });
      return { success: res?.success ?? false, error: res?.error };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async disconnectAccount(params: { accountId: string }): Promise<ActionResult> {
    try {
      await ipc.telegram?.stopBot(params.accountId);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  async checkHealth(params: HealthParams): Promise<HealthResult> {
    try {
      const res = await ipc.telegram?.getActiveBots();
      const isActive = res?.bots?.some((b: any) => b.accountId === params.accountId) ?? false;
      // Also check if the bot is actually polling (not just registered)
      if (isActive) {
        const pollingRes = await ipc.telegram?.isBotPolling?.({ accountId: params.accountId });
        return { success: true, alive: pollingRes?.polling ?? isActive };
      }
      return { success: true, alive: false };
    } catch {
      return { success: false, alive: false };
    }
  }
}
