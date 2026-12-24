/**
 * igIpc.ts: typed facade over window.electronAPI.instagram (generic 'ig:*' bridge of the preload).
 * One typed method per 'ig:*' handler (login ones from instagramLoginIpc.ts, chat ones from instagramChatIpc.ts); components
 * never call the raw bridge. Chat methods answer { success: true, ...result } or { success: false, error, code? }.
 */
import type { ChannelBridgeEvent, ChannelBridgeIpc } from '../ipc';
import type { IgAccountStatusInfo, IgParticipant, IgThread } from '../../../models/instagram';
import type { HistorySyncStatus } from '../../../shared/chat/historySync';
import { tr } from '../../../shared/i18n';

/** Read at call time: the bridge is absent in tests and in old preloads. */
function bridge(): ChannelBridgeIpc | undefined {
  return typeof window !== 'undefined' ? window.electronAPI?.instagram : undefined;
}

/** Invokes 'ig:<name>'; rejects when the bridge is missing or the name is invalid. */
export function call<T = any>(name: string, payload?: unknown): Promise<T> {
  const api = bridge();
  if (!api) return Promise.reject(new Error(tr('Kênh này chưa sẵn sàng')));
  return api.invoke(name, payload) as Promise<T>;
}

/** Subscribes to 'ig:event'; returns the unsubscribe function (no-op without a bridge). */
export function onEvent<T = any>(callback: (event: ChannelBridgeEvent<T>) => void): () => void {
  // Generic listener first ('ig:event' is in the preload allowlist and relayed to employees, like the other channel events)
  const off = typeof window !== 'undefined' ? window.electronAPI?.on?.('ig:event', callback) : undefined;
  if (typeof off === 'function') return off;
  const api = bridge();
  return api ? api.onEvent(callback as (event: ChannelBridgeEvent) => void) : () => {};
}

export type IgResult<T = {}> = ({ success: true } & T) | { success: false; error: string; code?: string };

// ─── Payloads ─────────────────────────────────────────────────────────────

export interface IgAccountArg { accountId: string }
export interface IgChatArg extends IgAccountArg { threadId: string }
export interface IgMessageArg extends IgChatArg { msgId: string }

/** Reply target: a message id, or { msgId } (the service reads sender and text from its own row). */
export type IgReplyArg = string | { msgId: string; senderId?: string; text?: string };
export interface IgMentionArg { pos: number; len: number; uid: string }

interface IgSendArg extends IgChatArg { replyTo?: IgReplyArg | null }
export interface IgSendTextArg extends IgSendArg { text: string; mentions?: IgMentionArg[] }
export interface IgSendMediaArg extends IgSendArg {
  filePath: string;
  /** image | video | gif | audio | sticker (the composer's 'photo', 'animation', 'video_note' are accepted too). */
  kind?: string;
  fileType?: string;
  /** Sent as a separate text message after the media (Instagram has no caption). */
  caption?: string;
  mimetype?: string;
  width?: number;
  height?: number;
  /** Library item on an employee machine (see SendAttachmentParams.libraryUuid). */
  _libraryUuid?: string;
}
export interface IgSendAlbumArg extends IgSendArg { filePaths: string[]; kind?: string; caption?: string }
export interface IgSendVoiceArg extends IgSendArg { filePath: string; durationMs?: number; durationSec?: number; waveform?: number[]; _libraryUuid?: string }

export interface IgSendOutcome { messageId: string; msgId: string; otid: string; timestamp: number; captionMessageId?: string; captionError?: string }
export interface IgPathResult { localPath: string; path: string }

/** Answer of the login handlers (InstagramLoginManager): the step plus flags of the wizard. */
export interface IgLoginAnswer {
  success: boolean;
  sessionId?: string;
  step?: any;
  waiting?: boolean;
  cancelled?: boolean;
  ended?: boolean;
  expired?: boolean;
  complete?: boolean;
  accountId?: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
  error?: string;
  reason?: string;
  code?: string;
}

export type IgStatusEntry = IgAccountStatusInfo & { online?: boolean };

const m = <P = IgAccountArg, R = {}>(name: string) => (payload: P): Promise<IgResult<R>> => call<IgResult<R>>(name, payload);

export const igIpc = {
  call,
  onEvent,

  // Login / session (answers are IgLoginAnswer)
  loginStart: (payload: { proxyId?: number | null; username?: string; password?: string } = {}) => call<IgLoginAnswer>('loginStart', payload),
  loginSubmit: (payload: { sessionId?: string; input?: Record<string, string> }) => call<IgLoginAnswer>('loginSubmit', payload),
  loginWait: (payload: { sessionId?: string }) => call<IgLoginAnswer>('loginWait', payload),
  loginBack: (payload: { sessionId?: string }) => call<IgLoginAnswer>('loginBack', payload),
  loginRunWebStep: (payload: { sessionId?: string }) => call<IgLoginAnswer>('loginRunWebStep', payload),
  loginCancel: (payload: { sessionId?: string }) => call<IgLoginAnswer>('loginCancel', payload),
  getStatus: (payload: { accountId?: string } = {}) =>
    call<{ success: boolean; error?: string; bridgeAvailable?: boolean; status?: IgStatusEntry; statuses?: IgStatusEntry[] }>('getStatus', payload),
  connect: (payload: IgAccountArg) => call<{ success: boolean; error?: string; needsRelogin?: boolean }>('connect', payload),
  disconnect: (payload: IgAccountArg) => call<{ success: boolean; error?: string }>('disconnect', payload),

  // Sending
  sendText: m<IgSendTextArg, IgSendOutcome>('sendText'),
  sendMedia: m<IgSendMediaArg, IgSendOutcome>('sendMedia'),
  sendAlbum: m<IgSendAlbumArg, { messageId: string; msgId: string; messageIds: string[]; captionMessageId?: string; captionError?: string }>('sendAlbum'),
  sendVoice: m<IgSendVoiceArg, IgSendOutcome>('sendVoice'),

  // Actions on a message
  react: m<IgMessageArg & { emoji: string }, { timestamp: number }>('react'),
  editMessage: m<IgMessageArg & { text: string }, { editCount: number }>('editMessage'),
  unsendMessage: m<IgMessageArg>('unsendMessage'),
  pinMessage: m<IgMessageArg & { pin?: boolean; replaceOldest?: boolean }>('pinMessage'),
  unpinMessage: m<IgMessageArg>('unpinMessage'),
  downloadMedia: m<IgMessageArg & { index?: number }, IgPathResult>('downloadMedia'),
  refreshMedia: m<IgMessageArg & { index?: number }, { url: string }>('refreshMedia'),
  fetchShareMedia: m<IgMessageArg & { index?: number }, IgPathResult>('fetchShareMedia'),

  // Conversation state
  sendTyping: m<IgChatArg & { typing?: boolean }>('sendTyping'),
  markRead: m<IgChatArg>('markRead'),
  acceptRequest: m<IgChatArg, { folder: string }>('acceptRequest'),
  pinChat: m<IgChatArg & { pin?: boolean }>('pinChat'),
  muteChat: m<IgChatArg & { mute?: boolean; durationSec?: number; until?: number }, { mutedUntil: number }>('muteChat'),
  /** Deplao copy only by default; `deleteOnInstagram` also deletes the chat on Instagram (`markSpam`: future requests go to spam). */
  deleteChat: m<IgChatArg & { deleteOnInstagram?: boolean; markSpam?: boolean; deleteLocal?: boolean }, { deletedOnInstagram: boolean; deletedLocal: boolean }>('deleteChat'),
  loadMoreHistory: m<IgChatArg & { limit?: number }, { inserted: number; hasMore: boolean }>('loadMoreHistory'),
  // "Tải tin nhắn cũ" over a time range (Boss only; ms, null = no limit)
  startHistorySync: m<IgAccountArg & { fromTs: number | null; toTs: number | null }, { status: HistorySyncStatus | null }>('startHistorySync'),
  cancelHistorySync: m<IgAccountArg, { cancelled: boolean; status: HistorySyncStatus | null }>('cancelHistorySync'),
  getHistorySyncStatus: m<IgAccountArg, { status: HistorySyncStatus | null }>('getHistorySyncStatus'),

  // People
  searchUsers: m<IgAccountArg & { query: string }, { users: IgParticipant[] }>('searchUsers'),
  startChat: m<IgAccountArg & { userId?: string; username?: string }, { threadId: string; thread: IgThread }>('startChat'),
  getProfile: m<IgAccountArg & { userId: string }, { person: unknown }>('getProfile'),
  blockUser: m<IgAccountArg & { userId?: string; igid?: string; blocked?: boolean }>('blockUser'),
  unblockUser: m<IgAccountArg & { userId?: string; igid?: string }>('unblockUser'),

  // Groups
  createGroup: m<IgAccountArg & { userIds: string[]; name?: string }, { threadId: string; thread?: IgThread }>('createGroup'),
  updateGroupTitle: m<IgChatArg & { name: string }>('updateGroupTitle'),
  updateGroupAvatar: m<IgChatArg & { filePath?: string }>('updateGroupAvatar'),
  addMembers: m<IgChatArg & { userIds: string[]; igids?: string[] }>('addMembers'),
  removeMember: m<IgChatArg & { userId: string; igid?: string }>('removeMember'),
  updateAdmins: m<IgChatArg & { userIds: string[]; admin?: boolean; igids?: string[] }>('updateAdmins'),
  leaveGroup: m<IgChatArg>('leaveGroup'),
};

export default igIpc;
