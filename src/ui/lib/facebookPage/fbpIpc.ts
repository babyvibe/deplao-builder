/**
 * fbpIpc.ts: typed facade over window.electronAPI.facebookPage (generic 'fbp:*' bridge of the preload). One method per
 * handler of electron/ipc/facebookPage/facebookPageIpc.ts; components never call the raw bridge. Answers are
 * { success: true, ...result } or { success: false, error, code? }.
 */
import type { ChannelBridgeEvent, ChannelBridgeIpc } from '../ipc';
import type { FbpAccountStatusInfo, FbpCustomerCard, FbpManagedPage, FbpSyncProgress } from '../../../models/facebookPage';
import type { FbpCommentsChanged, FbpPost, FbpSource, FbpStoredComment } from '../../../models/facebookPage/comments';
import type { HistorySyncStatus } from '../../../shared/chat/historySync';
import { tr } from '../../../shared/i18n';

/** Read at call time: the bridge is absent in tests and in old preloads. */
function bridge(): ChannelBridgeIpc | undefined {
  return typeof window !== 'undefined' ? window.electronAPI?.facebookPage : undefined;
}

/** Invokes 'fbp:<name>'; rejects when the bridge is missing or the name is invalid. */
export function call<T = any>(name: string, payload?: unknown): Promise<T> {
  const api = bridge();
  if (!api) return Promise.reject(new Error(tr('Kênh này chưa sẵn sàng')));
  return api.invoke(name, payload) as Promise<T>;
}

/** Subscribes to 'fbp:event' (src/services/facebookPage/fbpEvents.ts); returns the unsubscribe function. */
export function onEvent<T = any>(callback: (event: ChannelBridgeEvent<T>) => void): () => void {
  // Generic listener first: it is relayed to employees like the other channel events
  const off = typeof window !== 'undefined' ? window.electronAPI?.on?.('fbp:event', callback) : undefined;
  if (typeof off === 'function') return off;
  const api = bridge();
  return api ? api.onEvent(callback as (event: ChannelBridgeEvent) => void) : () => {};
}

export type FbpResult<T = {}> = ({ success: true } & T) | { success: false; error: string; code?: string };

export interface FbpAccountArg { accountId: string }
export interface FbpChatArg extends FbpAccountArg { threadId: string }
export interface FbpMessageArg extends FbpChatArg { msgId: string }
interface FbpSendArg extends FbpChatArg {
  /** A message id, or { msgId } (the service reads sender and text from its own row). */
  replyTo?: string | { msgId: string; senderId?: string; text?: string } | null;
}
interface FbpFileArg extends FbpSendArg {
  filePath: string;
  /** Library item on an employee machine (see SendAttachmentParams.libraryUuid). */
  _libraryUuid?: string;
}

export interface FbpSendOutcome { messageId: string; msgId: string; otid: string; timestamp: number; messageIds?: string[]; captionMessageId?: string; captionError?: string }
export interface FbpLoadResult { inserted: number; hasMore: boolean }
/** `hostAccountId`: the Messenger account that opens the Page (only in the answer of getStatus). */
export type FbpStatusEntry = FbpAccountStatusInfo & { online?: boolean; hostAccountId?: string };
export type FbpPageChoice = FbpManagedPage & { added: boolean };
export interface FbpAddedPage { accountId: string; name: string; avatarUrl: string; isNew: boolean }

/** Payloads of 'fbp:event'. */
export interface FbpEventData {
  accountStatus: FbpStatusEntry;
  sync: FbpSyncProgress;
  profileUpdated: { userId: string; name: string; avatarUrl: string };
  mediaRefreshed: { threadId: string; msgId: string; attachments: any[] };
  mediaExpired: { threadId: string; msgId: string };
  comments: FbpCommentsChanged;
}

export interface FbpPostArg extends FbpAccountArg { postId: string }
export interface FbpCommentArg extends FbpAccountArg { commentId: string }
/** A post with its comments: those directly under it (the newest first), then the answers below them (the oldest first). */
export interface FbpPostView { post: FbpPost; comments: FbpStoredComment[]; hasOlder: boolean }
/** A conversation about one post, of a customer who may have several. */
export interface FbpCommentThreadRow { threadId: string; postId: string; postText: string; postPicture: string; lastMessage: string; at: number; unread: number }
export interface FbpCommentOutcome { commentId: string; messageId: string; threadId: string; comment: FbpStoredComment | null }
/** Text, a picture, or both. `_libraryUuid`: see FbpFileArg. */
interface FbpWriteArg { text?: string; filePath?: string; _libraryUuid?: string }
/** `problem`: why no comments come in at the moment, in words; '' = nothing is wrong. */
export interface FbpCommentSettings { on: boolean; problem: string }

const m = <P = FbpAccountArg, R = {}>(name: string) => (payload: P): Promise<FbpResult<R>> => call<FbpResult<R>>(name, payload);

export const fbpIpc = {
  call,
  onEvent,

  // Adding Pages with a Messenger account (`hostAccountId` = its Facebook id)
  listPages: m<{ hostAccountId: string }, { pages: FbpPageChoice[]; more: boolean }>('listPages'),
  checkPage: m<{ hostAccountId: string; input: string }, { page: FbpPageChoice }>('checkPage'),
  /** Without `proxyId` a Page keeps the proxy it has. */
  addPages: m<{ hostAccountId: string; pages: Array<Pick<FbpManagedPage, 'pageId'> & Partial<FbpManagedPage>>; proxyId?: number | null }, { accounts: FbpAddedPage[] }>('addPages'),

  // Connection
  getStatus: (payload: { accountId?: string } = {}) =>
    call<{ success: boolean; error?: string; status?: FbpStatusEntry; statuses?: FbpStatusEntry[] }>('getStatus', payload),
  /** `needsRelogin`: only signing in to the Messenger account again helps. */
  connect: (payload: FbpAccountArg) => call<{ success: boolean; error?: string; needsRelogin?: boolean }>('connect', payload),
  disconnect: m('disconnect'),

  // Sending
  sendText: m<FbpSendArg & { text: string }, FbpSendOutcome>('sendText'),
  sendMedia: m<FbpFileArg & { caption?: string; width?: number; height?: number }, FbpSendOutcome>('sendMedia'),
  sendAlbum: m<FbpSendArg & { filePaths: string[]; caption?: string }, FbpSendOutcome>('sendAlbum'),
  sendVoice: m<FbpFileArg & { durationMs?: number }, FbpSendOutcome>('sendVoice'),

  // A message, a chat, a customer
  react: m<FbpMessageArg & { emoji: string }>('react'),
  markRead: m<FbpChatArg>('markRead'),
  /** The newest messages of a chat shown for the first time. */
  openThread: m<FbpChatArg, FbpLoadResult>('openThread'),
  loadMoreHistory: m<FbpChatArg, FbpLoadResult>('loadMoreHistory'),
  downloadMedia: m<FbpMessageArg & { index?: number }, { localPath: string; path: string }>('downloadMedia'),
  refreshMedia: m<FbpMessageArg & { index?: number }, { url: string; attachments: any[] }>('refreshMedia'),
  getProfile: m<FbpAccountArg & { userId: string }, { person: { id: string; name: string; avatar: string } | null }>('getProfile'),
  /** Their personal profile and what Facebook tells about them, kept for a week. `known`: only what is here (null = never asked); `again`: ask Facebook now. */
  customerCard: m<FbpChatArg & { known?: boolean; again?: boolean }, { card: FbpCustomerCard | null }>('customerCard'),
  /** The ad, post or comment a line of Facebook is about (null: none). `again`: ask Facebook even if it did not show it before. */
  messageSource: m<FbpMessageArg & { again?: boolean }, { source: FbpSource | null }>('messageSource'),
  /** Where a Messenger chat came from, from what is here: Facebook is not asked. `at`: the time of its line. */
  chatSource: m<FbpChatArg, { source: FbpSource | null; at: number }>('chatSource'),

  // Posts and their comments (public, except replyPrivately)
  /** With comments, the newest change first; `all`: every post of the Page, asked for at Facebook. */
  listPosts: m<FbpAccountArg & { all?: boolean; next?: string; ids?: string[] }, { posts: FbpPost[]; next: string }>('listPosts'),
  /** `fresh`: ask Facebook, whatever is here. */
  openPost: m<FbpPostArg & { fresh?: boolean }, FbpPostView>('openPost'),
  /** The post itself as Facebook has it now: the large picture, all of its text. */
  postDetails: m<FbpPostArg, { post: FbpPost }>('postDetails'),
  moreComments: m<FbpPostArg & { before: { at: number; id: string } }, FbpPostView>('moreComments'),
  loadAnswers: m<FbpCommentArg, { comments: FbpStoredComment[] }>('loadAnswers'),
  threadPost: m<FbpChatArg, { post: FbpPost; hasChat: boolean }>('threadPost'),
  customerThreads: m<FbpAccountArg & { customerId: string }, { threads: FbpCommentThreadRow[]; hasChat: boolean }>('customerThreads'),
  /** The user has seen all of it: none of its conversations is unread any more. */
  markPostRead: m<FbpPostArg, { read: number }>('markPostRead'),
  commentOnPost: m<FbpPostArg & FbpWriteArg, FbpCommentOutcome>('commentOnPost'),
  answerComment: m<FbpCommentArg & FbpWriteArg, FbpCommentOutcome>('answerComment'),
  editComment: m<FbpCommentArg & { text: string }, FbpCommentOutcome>('editComment'),
  deleteComment: m<FbpCommentArg>('deleteComment'),
  hideComment: m<FbpCommentArg & { hidden: boolean }, FbpCommentOutcome>('hideComment'),
  reactToComment: m<FbpCommentArg & { emoji: string }>('reactToComment'),
  /** One message to its author, in their Messenger chat with the Page (`threadId`); once per comment. */
  replyPrivately: m<FbpCommentArg & { text: string }, { threadId: string }>('replyPrivately'),
  getCommentSettings: m<FbpAccountArg, FbpCommentSettings>('getCommentSettings'),
  setCommentSettings: m<FbpAccountArg & { on: boolean }, FbpCommentSettings>('setCommentSettings'),

  // "Tải tin nhắn cũ" over a time range (Boss only; ms, null = no limit)
  startHistorySync: m<FbpAccountArg & { fromTs: number | null; toTs: number | null }, { status: HistorySyncStatus | null }>('startHistorySync'),
  cancelHistorySync: m<FbpAccountArg, { cancelled: boolean; status: HistorySyncStatus | null }>('cancelHistorySync'),
  getHistorySyncStatus: m<FbpAccountArg, { status: HistorySyncStatus | null }>('getHistorySyncStatus'),
};
