/**
 * FacebookPageAdapter: ChannelAdapter of Facebook Pages ('fbp:*' IPC through lib/facebookPage/fbpIpc). Facebook gives a Page no
 * unsend, edit, typing, block or poll: those stay with the base class.
 */
import { BaseChannelAdapter } from './BaseChannelAdapter';
import type {
  ActionResult, ConnectParams, DisconnectParams, HealthParams, HealthResult, MarkReadParams, ReactionParams,
  SendAttachmentParams, SendAttachmentsParams, SendMessageParams, SendVideoParams,
} from './ChannelAdapter';
import { Channel } from '../../../../configs/channels/channelConfig';
import { tr } from '../../../../shared/i18n';
import { fbpIpc, type FbpResult } from '../../facebookPage/fbpIpc';

/** Id of the quoted message (JSON string from buildQuotePayload, or the object). The service reads the rest from its own row. */
function replyOf(quote: unknown, replyToMsgId?: string): string | undefined {
  let q: any = quote;
  if (typeof q === 'string' && q) {
    try { q = JSON.parse(q); } catch { q = null; }
  }
  return String(q?.msgId ?? q?.msg_id ?? replyToMsgId ?? '') || undefined;
}

/** Runs a call and turns its answer, or its failure, into an ActionResult. TIMEOUT = Facebook did not confirm: the message may be there. */
async function done(ask: () => Promise<FbpResult<any> | undefined>): Promise<ActionResult> {
  try {
    const res: any = await ask();
    if (!res?.success) return { success: false, uncertain: res?.code === 'TIMEOUT', error: res?.error || tr('Kênh này chưa sẵn sàng') };
    return { success: true, ...(res.messageId ? { msgId: String(res.messageId), messageId: String(res.messageId) } : {}) };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export class FacebookPageAdapter extends BaseChannelAdapter {
  readonly channel: Channel = 'facebook_page';

  protected notSupported(_action: string): ActionResult {
    return { success: false, error: tr('Kênh này chưa hỗ trợ') };
  }

  // ─── Sending ───────────────────────────────────────────────────────────

  async sendMessage({ accountId, threadId, body, quote }: SendMessageParams): Promise<ActionResult> {
    return done(() => fbpIpc.sendText({ accountId, threadId, text: body, replyTo: replyOf(quote) }));
  }

  /** A text with a file goes out as a message of its own after it (the service keeps that order). */
  async sendAttachment(params: SendAttachmentParams): Promise<ActionResult> {
    const { accountId, threadId, filePath, body } = params;
    const file = {
      accountId, threadId, filePath, replyTo: replyOf(params.quote, params.replyToMsgId), ...(params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {}),
    };
    return done(() => (params.fileType === 'voice' ? fbpIpc.sendVoice(file) : fbpIpc.sendMedia({ ...file, caption: body || undefined })));
  }

  /** Photos go out as one message. */
  async sendAttachments(params: SendAttachmentsParams): Promise<ActionResult> {
    let messageIds: string[] | undefined;
    const answer = await done(async () => {
      const res = await fbpIpc.sendAlbum({
        accountId: params.accountId, threadId: params.threadId, filePaths: params.filePaths, caption: params.body || undefined,
        replyTo: replyOf(params.quote, params.replyToMsgId),
      });
      messageIds = (res as any)?.messageIds;
      return res;
    });
    return { ...answer, ...({ messageIds } as object) };
  }

  async sendVideo(params: SendVideoParams): Promise<ActionResult> {
    return done(() => fbpIpc.sendMedia({
      accountId: params.accountId, threadId: params.threadId, filePath: params.filePath, caption: params.body || undefined,
      width: params.width, height: params.height, replyTo: replyOf(params.quote, params.replyToMsgId),
      ...(params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {}),
    }));
  }

  // ─── A message, a chat ─────────────────────────────────────────────────

  async addReaction(params: ReactionParams): Promise<ActionResult> {
    const { accountId, threadId } = params;
    if (!threadId) return { success: false, error: tr('Thiếu cuộc trò chuyện') };
    return done(() => fbpIpc.react({ accountId, threadId, msgId: params.messageId, emoji: params.action === 'remove' ? '' : params.emoji }));
  }

  async markAsRead({ accountId, threadId }: MarkReadParams): Promise<ActionResult> {
    return done(() => fbpIpc.markRead({ accountId, threadId }));
  }

  /** "Tải thêm tin cũ": the page before the oldest stored message. */
  async loadMoreHistory(params: { accountId: string; threadId: string }): Promise<ActionResult & { inserted?: number; hasMore?: boolean }> {
    let page: any;
    const answer = await done(async () => (page = await fbpIpc.loadMoreHistory(params)));
    return answer.success ? { success: true, inserted: page.inserted, hasMore: page.hasMore } : answer;
  }

  // ─── Account ───────────────────────────────────────────────────────────

  async connectAccount({ accountId }: ConnectParams): Promise<ActionResult> {
    return done(() => fbpIpc.connect({ accountId }) as Promise<FbpResult>);
  }

  async disconnectAccount({ accountId }: DisconnectParams): Promise<ActionResult> {
    return done(() => fbpIpc.disconnect({ accountId }));
  }

  async checkHealth({ accountId }: HealthParams): Promise<HealthResult> {
    try {
      const res = await fbpIpc.getStatus({ accountId });
      if (!res?.success) return { success: false, alive: false, error: res?.error };
      return { success: true, alive: !!res.status?.online, ...(res.status?.message ? { error: res.status.message } : {}) };
    } catch (err: any) {
      return { success: false, alive: false, error: err?.message || String(err) };
    }
  }
}
