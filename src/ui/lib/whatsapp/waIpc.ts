/**
 * waIpc.ts: typed facade over window.electronAPI.whatsapp (generic 'wa:*' bridge of the preload).
 * One typed method per 'wa:*' handler (login ones from whatsappLoginIpc.ts, chat ones from whatsappChatIpc.ts); components never
 * call the raw bridge. Every method answers { success: true, ...result } or { success: false, error, code? }.
 */
import type { ChannelBridgeEvent, ChannelBridgeIpc } from '../ipc';
import type { WaAccountStatus } from '../../../models/whatsapp';
import type { HistorySyncStatus } from '../../../shared/chat/historySync';
import { tr } from '../../../shared/i18n';

/** Read at call time: the bridge is absent in tests and in old preloads. */
function bridge(): ChannelBridgeIpc | undefined {
  return typeof window !== 'undefined' ? window.electronAPI?.whatsapp : undefined;
}

/** Invokes 'wa:<name>'; rejects when the bridge is missing or the name is invalid. */
export function call<T = any>(name: string, payload?: unknown): Promise<T> {
  const api = bridge();
  if (!api) return Promise.reject(new Error(tr('Kênh này chưa sẵn sàng')));
  return api.invoke(name, payload) as Promise<T>;
}

/** Subscribes to 'wa:event'; returns the unsubscribe function (no-op without a bridge). */
export function onEvent<T = any>(callback: (event: ChannelBridgeEvent<T>) => void): () => void {
  // Generic listener first ('wa:event' is in the preload allowlist and relayed to employees, like the other channel events)
  const off = typeof window !== 'undefined' ? window.electronAPI?.on?.('wa:event', callback) : undefined;
  if (typeof off === 'function') return off;
  const api = bridge();
  return api ? api.onEvent(callback as (event: ChannelBridgeEvent) => void) : () => {};
}

export interface WaFailure { success: false; error: string; code?: string }
export type WaResult<T = {}> = ({ success: true } & T) | WaFailure;

/** Type guard for the failure branch (plain truthiness narrowing does not reach it through the intersection). */
export function isWaFailure(res: WaResult<any> | undefined | null): res is WaFailure {
  return !res || res.success !== true;
}

// ─── Payloads ─────────────────────────────────────────────────────────────

export interface WaAccountArg { accountId: string }
export interface WaChatArg extends WaAccountArg { threadId: string }
export interface WaMessageArg extends WaChatArg { msgId: string; senderId?: string; fromMe?: boolean; timestamp?: number }

export interface WaReplyArg { msgId: string; senderId?: string; fromMe?: boolean; text?: string; type?: string }
export interface WaStyleArg { start: number; len: number; st: string }
export interface WaMentionArg { pos: number; len: number; uid: string }

interface WaSendArg extends WaChatArg { replyTo?: WaReplyArg | string | null; ephemeralSec?: number }
export interface WaSendTextArg extends WaSendArg {
  text: string;
  styles?: WaStyleArg[];
  mentions?: WaMentionArg[];
  mentionAll?: boolean;
  linkPreview?: { url: string; title?: string; description?: string; thumbnailPath?: string };
}
export interface WaSendMediaArg extends WaSendArg {
  filePath: string;
  /** image | video | gif | audio | voice | sticker | document (the composer's 'file' / 'animation' are accepted too). */
  kind?: string;
  fileType?: string;
  caption?: string;
  styles?: WaStyleArg[];
  mentions?: WaMentionArg[];
  fileName?: string;
  mimetype?: string;
  viewOnce?: boolean;
  width?: number;
  height?: number;
  durationSec?: number;
  waveform?: string;
  animated?: boolean;
  thumbPath?: string;
  /** Library item on an employee machine (see SendAttachmentParams.libraryUuid). */
  _libraryUuid?: string;
}
export interface WaSendAlbumArg extends WaSendArg {
  filePaths: string[];
  kind?: string;
  caption?: string;
  styles?: WaStyleArg[];
  mentions?: WaMentionArg[];
}

export interface WaSendOutcome { messageId: string; msgId: string; timestamp: number; serverId?: string }
export interface WaPathResult { localPath: string; path: string }

export interface WaPrivacySettings { [setting: string]: string }

export interface WaGroupUpdateArg extends WaChatArg {
  name?: string;
  topic?: string;
  photoPath?: string;
  removePhoto?: boolean;
  announce?: boolean;
  locked?: boolean;
  joinApproval?: boolean;
  memberAddMode?: 'admin_add' | 'all_member_add';
  ephemeralSec?: number;
}

const m = <P = WaAccountArg, R = {}>(name: string) => (payload: P): Promise<WaResult<R>> => call<WaResult<R>>(name, payload);

export const waIpc = {
  call,
  onEvent,

  // Login / session
  loginQR: m<{ proxyId?: number; accountId?: string; historyDays?: number; fullHistory?: boolean }, { loginId: string }>('loginQR'),
  loginPhone: m<{ phone: string; proxyId?: number; accountId?: string; historyDays?: number; fullHistory?: boolean }, { loginId: string; code: string }>('loginPhone'),
  loginPasskey: m<{ loginId: string; response?: unknown; confirm?: boolean }>('loginPasskey'),
  loginCancel: m<{ loginId?: string }>('loginCancel'),
  getStatus: m<{ accountId?: string } | undefined, { status?: WaAccountStatus; statuses?: WaAccountStatus[] }>('getStatus'),
  connect: m<WaAccountArg>('connect'),

  // Sending
  sendText: m<WaSendTextArg, WaSendOutcome>('sendText'),
  sendMedia: m<WaSendMediaArg, WaSendOutcome>('sendMedia'),
  sendAlbum: m<WaSendAlbumArg, WaSendOutcome & { messageIds: string[] }>('sendAlbum'),
  sendVoice: m<WaSendMediaArg, WaSendOutcome>('sendVoice'),
  sendSticker: m<WaSendMediaArg, WaSendOutcome>('sendSticker'),
  sendLocation: m<WaSendArg & { latitude: number; longitude: number; name?: string; address?: string; url?: string }, WaSendOutcome>('sendLocation'),
  sendContact: m<WaSendArg & { contacts: Array<{ displayName: string; vcard: string }> }, WaSendOutcome>('sendContact'),
  sendPoll: m<WaSendArg & { question: string; options: string[]; selectableCount?: number }, WaSendOutcome>('sendPoll'),
  votePoll: m<WaMessageArg & { options: string[] }>('votePoll'),
  forwardMessage: m<WaMessageArg & { targetThreadIds?: string[]; targetThreadId?: string }, WaSendOutcome & { results: Array<{ threadId: string; messageId?: string; error?: string }> }>('forwardMessage'),

  // Actions on a message
  react: m<WaMessageArg & { emoji: string }>('react'),
  editMessage: m<WaMessageArg & { text: string; styles?: WaStyleArg[]; mentions?: WaMentionArg[] }>('editMessage'),
  revokeMessage: m<WaMessageArg>('revokeMessage'),
  pinMessage: m<WaMessageArg & { pin?: boolean; durationSec?: number }>('pinMessage'),
  starMessage: m<WaMessageArg & { starred?: boolean }>('starMessage'),
  downloadMedia: m<WaChatArg & { msgId: string; index?: number; retry?: boolean }, WaPathResult>('downloadMedia'),

  // Conversation state
  sendTyping: m<WaChatArg & { state?: 'composing' | 'recording' | 'paused' }>('sendTyping'),
  subscribePresence: m<WaChatArg>('subscribePresence'),
  markRead: m<WaChatArg, { count: number }>('markRead'),
  markUnread: m<WaChatArg & { unread?: boolean }>('markUnread'),
  archiveChat: m<WaChatArg & { archive?: boolean }>('archiveChat'),
  pinChat: m<WaChatArg & { pin?: boolean }>('pinChat'),
  muteChat: m<WaChatArg & { mute?: boolean; durationSec?: number; until?: number }, { mutedUntil: number }>('muteChat'),
  setDisappearing: m<WaAccountArg & { threadId?: string; seconds: number; default?: boolean }, { timerSec: number }>('setDisappearing'),
  deleteChat: m<WaChatArg & { deleteOnWhatsApp?: boolean; deleteMedia?: boolean; deleteLocal?: boolean }, { deletedOnWhatsApp: boolean; deletedLocal: boolean }>('deleteChat'),
  /** requested false: nothing to ask for (`end`: the chat starts there, or the phone already said there is nothing older). */
  loadMoreHistory: m<WaChatArg & { count?: number }, { requested: boolean; requestId?: string; end?: boolean }>('loadMoreHistory'),
  // "Tải tin nhắn cũ" over a time range (Boss only; ms, null = no limit)
  startHistorySync: m<WaAccountArg & { fromTs: number | null; toTs: number | null }, { status: HistorySyncStatus | null }>('startHistorySync'),
  cancelHistorySync: m<WaAccountArg, { cancelled: boolean; status: HistorySyncStatus | null }>('cancelHistorySync'),
  getHistorySyncStatus: m<WaAccountArg, { status: HistorySyncStatus | null }>('getHistorySyncStatus'),

  // People, numbers, privacy
  startChat: m<WaAccountArg & { phone?: string; jid?: string }, { threadId: string; jid: string; displayName: string; avatarUrl: string }>('startChat'),
  isOnWhatsApp: m<WaAccountArg & { phones: string[] }, { results: Array<{ query: string; phone: string; jid?: string; lid?: string; isIn: boolean; verifiedName?: string }> }>('isOnWhatsApp'),
  getUserInfo: m<WaAccountArg & { jids: string[] }, { users: any[] }>('getUserInfo'),
  blockUser: m<WaAccountArg & { userId: string; block?: boolean }, { jids: string[] }>('blockUser'),
  unblockUser: m<WaAccountArg & { userId: string }, { jids: string[] }>('unblockUser'),
  getBlocklist: m<WaAccountArg, { jids: string[] }>('getBlocklist'),
  getPrivacy: m<WaAccountArg & { refresh?: boolean }, { settings: WaPrivacySettings }>('getPrivacy'),
  setPrivacy: m<WaAccountArg & { setting: string; value: string }, { settings: WaPrivacySettings }>('setPrivacy'),
  setPushName: m<WaAccountArg & { name: string }, { pushName: string }>('setPushName'),
  rejectCall: m<WaAccountArg & { from: string; callId: string }>('rejectCall'),

  // Groups and communities
  createGroup: m<WaAccountArg & { name: string; participants?: string[]; parent?: string; isParent?: boolean }, { group: any; threadId: string }>('createGroup'),
  getGroupInfo: m<WaChatArg, { group: any }>('getGroupInfo'),
  getJoinedGroups: m<WaAccountArg, { groups: any[] }>('getJoinedGroups'),
  updateGroup: m<WaGroupUpdateArg, { pictureId?: string }>('updateGroup'),
  updateGroupMembers: m<WaChatArg & { action: 'add' | 'remove' | 'promote' | 'demote'; participants: string[] }, { participants: any[] }>('updateGroupMembers'),
  groupInviteLink: m<WaChatArg & { reset?: boolean }, { link: string }>('groupInviteLink'),
  joinGroup: m<WaAccountArg & { link?: string; code?: string; preview?: boolean }, { jid?: string; threadId?: string; group?: any }>('joinGroup'),
  leaveGroup: m<WaChatArg>('leaveGroup'),
  groupRequests: m<WaChatArg & { action?: 'list' | 'approve' | 'reject'; participants?: string[] }, { requests: any[]; participants: any[] }>('groupRequests'),
  getCommunityGroups: m<WaChatArg, { groups: any[] }>('getCommunityGroups'),

  // Channels (newsletters)
  newsletterList: m<WaAccountArg, { newsletters: any[] }>('newsletterList'),
  newsletterInfo: m<WaAccountArg & { threadId?: string; inviteCode?: string }, { newsletter: any }>('newsletterInfo'),
  newsletterFollow: m<WaChatArg & { follow?: boolean; mute?: boolean }>('newsletterFollow'),
  newsletterMessages: m<WaChatArg & { count?: number; before?: number | string }, { messages: any[] }>('newsletterMessages'),
  newsletterMarkViewed: m<WaChatArg & { serverIds: Array<number | string> }>('newsletterMarkViewed'),
};

export default waIpc;
