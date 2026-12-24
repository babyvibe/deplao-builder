/**
 * What the group management modules (this folder) need from the Telegram listener: the connection, the peer registry, names, and the
 * member RPC retry. Passed in, so TelegramUserListener.ts stays the only owner of that state and tests can use a fake client.
 */
import type { TelegramClient } from 'telegram';
import type { TelegramPeerType } from '../../../../models/telegram/telegram';
import { isTelegramChannelLike, type TelegramGroupPerson } from '../../../../shared/telegram/groupManage';
import type { TelegramChatSettings } from '../../../../shared/telegram/telegramQuickModel';
import { tr } from '../../../../shared/i18n';

export interface TelegramMemberCall<T> {
  ok: boolean;
  value?: T;
  code?: 'NOT_PARTICIPANT' | 'UNRESOLVED' | 'FAILED';
  error?: any;
}

export interface TelegramManageDeps {
  connect(accountId: string): { client: TelegramClient } | { error: string };
  peerType(accountId: string, client: TelegramClient, chatId: string): Promise<TelegramPeerType>;
  inputPeer(accountId: string, client: TelegramClient, peerId: string): Promise<any>;
  inputChannel(accountId: string, client: TelegramClient, chatId: string): Promise<any>;
  inputUser(accountId: string, client: TelegramClient, userId: string): Promise<any>;
  /** Runs a member RPC with the stored input, then once more with a fresh one when Telegram refuses it. */
  withMember<T>(
    accountId: string, client: TelegramClient, chatId: string, userId: string, peerType: TelegramPeerType,
    attempt: (input: any) => Promise<T>, firstInput?: 'user' | 'peer',
  ): Promise<TelegramMemberCall<T>>;
  basicGroupId(chatId: string): bigint;
  canonicalId(peer: any): string;
  cachePeer(accountId: string, peerId: string, entity: any): void;
  knownName(accountId: string, peerId: string): string;
  /** Saved picture of a person ('' = none): group member row, then conversation. */
  knownAvatar(accountId: string, chatId: string, userId: string): string;
  friendlyError(raw: string): string;
  log(level: 'info' | 'warn', accountId: string, event: string, data?: Record<string, unknown>): void;
  /** Fresh settings of the chat (getChatSettings). */
  settings(accountId: string, chatId: string): Promise<{ success: boolean; settings?: TelegramChatSettings; error?: string }>;
  /** Downloads missing pictures in the background. Only for people who are in the group: it also saves their member row (role included). */
  loadAvatars(accountId: string, chatId: string, client: TelegramClient, people: Array<{ user: any; role: number }>): void;
  memberLeft(accountId: string, chatId: string, userId: string): void;
  memberJoined(accountId: string, chatId: string, userIds: string[]): void;
  saveAdmins(accountId: string, chatId: string, admins: Array<{ memberId: string; role: number; rank: string }>): void;
  /** Topics were switched off / the allowed reactions changed: drop what Deplao remembers about the chat. */
  topicsTurnedOff(accountId: string, chatId: string): void;
  reactionsChanged(accountId: string, chatId: string): void;
  reactionCatalog(accountId: string, client: TelegramClient): Promise<Array<{ emoticon: string; premium: boolean }>>;
  /** A basic group became a supergroup: link both conversations. */
  groupUpgraded(accountId: string, oldId: string, newId: string, channel: any): void;
  /** Messages of one person were deleted on Telegram: mark Deplao's copies. */
  memberMessagesDeleted(accountId: string, chatId: string, userId: string): Promise<number>;
  /** Short text of a message for the action log. */
  messageText(message: any): string;
}

/** A failure with a sentence for the user; `code` lets the screen react (ask for a password, reload…). */
export class TelegramManageError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export function rawTelegramError(err: any): string {
  // GramJS keeps the length of a wait ("A wait of 30 seconds is required…") in `message` only: errorMessage is a bare "FLOOD" then
  if (typeof err?.seconds === 'number' && err.message) return String(err.message);
  return String(err?.errorMessage || err?.message || err || '');
}

export interface TelegramChatContext {
  client: TelegramClient;
  Api: any;
  accountId: string;
  chatId: string;
  peerType: TelegramPeerType;
  /** Supergroup, forum or channel (channels.* methods work). */
  channelLike: boolean;
  peer(): Promise<any>;
  channel(): Promise<any>;
  invoke(request: any): Promise<any>;
}

export type TelegramManageResult<T> = { success: boolean; error?: string; code?: string } & Partial<T>;

/** Connects, finds the kind of chat, runs the task; every error comes back as a sentence. */
export async function withTelegramChat<T extends object>(
  deps: TelegramManageDeps,
  accountId: string,
  chatId: string,
  task: (ctx: TelegramChatContext) => Promise<T>,
): Promise<TelegramManageResult<T>> {
  const failure = (error: string, code?: string) => ({ success: false, error, ...(code ? { code } : {}) }) as TelegramManageResult<T>;
  const conn = deps.connect(accountId);
  if ('error' in conn) return failure(conn.error);
  const { client } = conn;
  try {
    const { Api } = require('telegram');
    const peerType = await deps.peerType(accountId, client, chatId);
    if (peerType === 'user') return failure(tr('Đây không phải nhóm / kênh'));
    const result = await task({
      client, Api, accountId, chatId, peerType,
      channelLike: isTelegramChannelLike(peerType),
      peer: () => deps.inputPeer(accountId, client, chatId),
      channel: () => deps.inputChannel(accountId, client, chatId),
      invoke: (request: any) => client.invoke(request),
    });
    return { success: true, ...result };
  } catch (err: any) {
    if (err instanceof TelegramManageError) return failure(err.message, err.code);
    const raw = rawTelegramError(err);
    deps.log('warn', accountId, 'GROUP_MANAGE_FAILED', { chatId, error: raw });
    return failure(deps.friendlyError(raw));
  }
}

export function requireSupergroup(ctx: TelegramChatContext): void {
  if (!ctx.channelLike) throw new TelegramManageError(tr('Cần nâng cấp nhóm lên siêu nhóm trước'), 'BASIC_GROUP');
}

/** Error of a member call as a sentence; a person who already left is marked so in Deplao. */
export function throwMemberCall(deps: TelegramManageDeps, ctx: TelegramChatContext, userId: string, call: TelegramMemberCall<unknown>): void {
  if (call.ok) return;
  if (call.code === 'NOT_PARTICIPANT') {
    deps.memberLeft(ctx.accountId, ctx.chatId, userId);
    throw new TelegramManageError(tr('Người này đã rời nhóm'), 'NOT_PARTICIPANT');
  }
  if (call.code === 'FAILED') throw call.error;
  throw new TelegramManageError(tr('Không xác định được người này trên Telegram. Hãy tải lại danh sách thành viên rồi thử lại.'), 'UNRESOLVED');
}

export function telegramEntityName(entity: any): string {
  return String(entity?.title || [entity?.firstName, entity?.lastName].filter(Boolean).join(' ') || entity?.username || '').trim();
}

/** People and chats of an answer, by canonical id (`123` / `-100123`); their access hashes are remembered for later calls. */
export function indexTelegramPeers(deps: TelegramManageDeps, accountId: string, result: any): Map<string, any> {
  const map = new Map<string, any>();
  for (const entity of [...(result?.users || []), ...(result?.chats || [])]) {
    const id = deps.canonicalId(entity);
    if (!id) continue;
    map.set(id, entity);
    deps.cachePeer(accountId, id, entity);
  }
  return map;
}

export function telegramPerson(
  deps: TelegramManageDeps,
  accountId: string,
  chatId: string,
  id: string,
  peers: Map<string, any>,
): TelegramGroupPerson {
  const entity = peers.get(id);
  const active = (entity?.usernames || []).find((item: any) => item?.active && item?.username);
  return {
    id,
    name: (entity?.deleted ? tr('Tài khoản đã xoá') : telegramEntityName(entity)) || deps.knownName(accountId, id),
    username: String(entity?.username || active?.username || ''),
    avatar: deps.knownAvatar(accountId, chatId, id),
    isBot: !!entity?.bot,
    isSelf: id === accountId,
  };
}

/** Id of the person / channel in a participant (ChannelParticipantBanned / Left carry a Peer). */
export function participantId(deps: TelegramManageDeps, participant: any): string {
  if (participant?.userId != null) return String(participant.userId);
  return participant?.peer ? deps.canonicalId(participant.peer) : '';
}
