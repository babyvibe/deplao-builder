/**
 * TelegramBotChannelService.ts - Telegram Bot chat channel
 *
 * Handles inbox messages: save to DB, download media, broadcast UI events.
 * Also exposes all Bot API send/action methods.
 *
 * Polling is owned by TelegramBotIngressService (TG-015).
 * This service registers as an inbox consumer of the ingress.
 */

import axios from 'axios';
import { EventEmitter } from 'events';
import * as path from 'path';
import * as fs from 'fs';
import Logger from '../../../utils/Logger';
import DatabaseService from '../../database/DatabaseService';
import EventBroadcaster from '../../event/EventBroadcaster';
import FileStorageService from '../../file/FileStorageService';
import { copyMediaFile, writeMediaFile } from '../../file/writeMediaFile';
import { prepareOggVoiceNote, removeConverted, type PreparedVoiceNote } from '../../media/voiceNotes';
import { shouldFetchAvatar, markAvatarFetched, markAvatarSuccess, resetAvatarCache } from '../../../utils/telegram/avatarFetchCache';
import * as BotIngress from './TelegramBotIngressService';
import type { BotAccount, NormalizedUpdate, BotUpdateConsumer } from './TelegramBotIngressService';
import { getTelegramMessagePreview } from '../messages/TelegramMessagePreview';
import { refreshTelegramPreviewAfterEdit } from '../messages/telegramEditPreview';
import { isTelegramBotToken } from '../../../shared/accounts/storedCredential';
import { telegramSentTimestamp } from '../../../utils/time/serverClock';
import { tr } from '../../../shared/i18n';
import { isLocalMediaUrl, localMediaUrlToPath } from '../../../shared/media/localMediaUrl';
import { botApiFlags } from '../../../shared/telegram/botGroupRights';
import { botMediaLabel } from '../../../shared/telegram/botMediaLabel';
import { markBotGroupMemberLeft, rememberBotGroupMember } from './telegramBotMembers';
import {
  botAlbumAttachments, botDownloadAttachment, botMessageContent, botPersonName, forwardedBotMessageContent,
  getBotMentionAttachments, normalizeBotPollAttachment, type BotMessageContent, type StoredBotMessage,
} from './telegramBotMessageContent';
import { botServiceNotice, receiveBotNotice } from './telegramBotNotices';
import { followBotPollMessage, forgetBotPolls, updateBotPoll } from './telegramBotPolls';
import { telegramForwardFailure } from '../messages/telegramForwardRefusal';
import { TELEGRAM_FORWARD_MAX, telegramMessageNumber, type TelegramForwardResult } from '../../../shared/telegram/telegramForward';

const TELEGRAM_API = 'https://api.telegram.org';
const REQUEST_TIMEOUT = 30000;

/** Renderer may pass Electron's local-media:// URL. The Bot API needs a real file path. */
function resolveBotUploadPath(filePath: string): string {
  const candidate = isLocalMediaUrl(filePath) ? localMediaUrlToPath(filePath, { windows: process.platform === 'win32' }) : filePath;
  // DB local_paths may be relative to the configured storage folder.
  return FileStorageService.resolveAbsolutePath(candidate);
}

/** Telegram fetches a link itself. */
function isWebLink(filePath: string): boolean {
  return filePath.startsWith('http://') || filePath.startsWith('https://');
}

function appendBotUpload(form: any, field: string, filePath: string): void {
  if (isWebLink(filePath)) {
    form.append(field, filePath);
    return;
  }
  const resolvedPath = resolveBotUploadPath(filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(tr('File không tồn tại: {{v1}}', { v1: path.basename(resolvedPath) }));
  }
  form.append(field, fs.createReadStream(resolvedPath));
}

// Re-export BotAccount from ingress for backward compatibility
export type TelegramBotAccount = BotAccount;

/** Map accountId → registered account (for send methods) */
const registeredAccounts = new Map<string, BotAccount>();

const events = new EventEmitter();

// ─── One Bot API call ────────────────────────────────────────────────────────

/** Telegram asks to wait at most this long → wait and try once more, otherwise report it. */
const MAX_RETRY_WAIT_S = 5;

/** A refused call: Telegram's own description, never the URL (it holds the token). Status 0 without text = no answer from Telegram. */
export class TelegramBotCallError extends Error {
  constructor(message: string, readonly status = 0, readonly retryAfter = 0) {
    super(message);
  }
}

/** Answer of every call for a bot that is not connected. */
const botOffline = (): { success: false; error: string } => ({ success: false, error: tr('Bot chưa kết nối. Kết nối lại bot rồi thử lại.') });

/** Runs one Bot API method with the token of a connected bot. */
export async function callBotMethod<T = any>(accountId: string, method: string, payload: Record<string, unknown> = {}): Promise<T> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) throw new TelegramBotCallError(botOffline().error);
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/${method}`, payload, { timeout: REQUEST_TIMEOUT });
      if (!res.data?.ok) throw new TelegramBotCallError(String(res.data?.description || ''), Number(res.data?.error_code) || 0);
      return res.data.result as T;
    } catch (err: any) {
      if (err instanceof TelegramBotCallError) throw err;
      const retryAfter = Number(err?.response?.data?.parameters?.retry_after) || 0;
      if (attempt === 0 && retryAfter > 0 && retryAfter <= MAX_RETRY_WAIT_S) {
        await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
        continue;
      }
      throw new TelegramBotCallError(String(err?.response?.data?.description || ''), Number(err?.response?.status) || 0, retryAfter);
    }
  }
}

/** Content of a file Telegram keeps for the bot (getFile: up to 20 MB). */
export async function downloadBotFile(accountId: string, fileId: string): Promise<Buffer> {
  const file = await callBotMethod(accountId, 'getFile', { file_id: fileId });
  const bot = registeredAccounts.get(accountId);
  if (!bot || !file?.file_path) return Buffer.alloc(0);
  try {
    const res = await axios.get(`${TELEGRAM_API}/file/bot${bot.botToken}/${file.file_path}`, { responseType: 'arraybuffer', timeout: REQUEST_TIMEOUT });
    return Buffer.from(res.data);
  } catch (err: any) {
    throw new TelegramBotCallError('', Number(err?.response?.status) || 0);
  }
}

// ─── Event types ─────────────────────────────────────────────────────────────

export interface TelegramMessage {
  accountId: string;
  threadId: string;      // = chat_id
  threadType: number;    // 0=user, 1=group
  senderId: string;
  senderName: string;
  messageId: string;
  content: string;
  msgType: string;       // 'text', 'photo', 'video', 'document', 'sticker', 'audio', 'voice'
  timestamp: number;
  isSelf: boolean;
  attachments?: any[];
  replyToMessageId?: string;
  /** Forum topic (messages.topic_id, same column as the user-account path); empty = the chat's main timeline. */
  topicId?: string;
}

/** Bot API message_thread_id of a send: a forum topic id (positive integer); anything else posts to the main timeline. */
function botThreadId(messageThreadId?: string | number | null): number | undefined {
  const id = Number(messageThreadId);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** Same for the multipart (media) sends. */
function appendBotThread(form: any, messageThreadId?: string): void {
  const id = botThreadId(messageThreadId);
  if (id) form.append('message_thread_id', String(id));
}

/**
 * Bot API reply_parameters for a reply to message `replyTo` of the same chat. Supergroup message ids are the same for every
 * member, so a bot can answer a message only the owner's user account stored. The send still goes out if that message is gone.
 */
export function botReplyParameters(replyTo?: string | number | null): { message_id: number; allow_sending_without_reply: true } | undefined {
  const id = Number(replyTo);
  return Number.isSafeInteger(id) && id > 0 ? { message_id: id, allow_sending_without_reply: true } : undefined;
}

/** Same for the multipart (media) sends. */
function appendBotReply(form: any, replyTo?: string): void {
  const reply = botReplyParameters(replyTo);
  if (reply) form.append('reply_parameters', JSON.stringify(reply));
}

/**
 * Message a Bot API message answers, '' for none. Inside a forum topic Telegram also points reply_to_message at the topic root
 * (its creation message) when the message is no reply at all: that is topic routing, not a quote (same rule as the user-account path).
 */
export function botRepliedMessageId(message: any): string {
  const replied = message?.reply_to_message?.message_id;
  if (!replied) return '';
  const id = String(replied);
  const topicId = BotIngress.botMessageTopicId(message);
  if (topicId && (id === topicId || !!message.reply_to_message.forum_topic_created)) return '';
  return id;
}

// ─── Ingress consumer (inbox handler) ───────────────────────────────────────

/**
 * Handle an inbound message from the ingress service.
 * Called by TelegramBotIngressService for each 'message' update.
 */
async function handleInboundMessage(account: BotAccount, message: any): Promise<void> {
  if (!message) { Logger.warn('[TelegramBot] handleInboundMessage: null message'); return; }

  const chatId = String(message.chat?.id || '');
  const fromId = String(message.from?.id || '');
  const fromName = [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') || fromId;
  const isGroup = message.chat?.type === 'group' || message.chat?.type === 'supergroup';
  const isChannel = message.chat?.type === 'channel';
  const threadName = isGroup || isChannel ? String(message.chat?.title || '') : '';
  // Same as the posts the bot sends itself (saveSentBotMessage) and as a personal account; `isChannel` below tells the two apart
  const threadType = isGroup || isChannel ? 1 : 0;
  const timestamp = (message.date || Math.floor(Date.now() / 1000)) * 1000;
  const messageId = String(message.message_id || Date.now());

  Logger.log(`[TelegramBot] handleInboundMessage: chatId=${chatId} from=${fromName} msgId=${messageId} hasText=${!!message.text} hasPhoto=${!!message.photo} hasVideo=${!!message.video} hasDocument=${!!message.document} hasSticker=${!!message.sticker}`);

  const { content, msgType, attachments } = botMessageContent(message);

  // Reply-to (the topic root Telegram adds inside a forum topic is not a reply, see botRepliedMessageId)
  const topicId = BotIngress.botMessageTopicId(message);
  const replyToMessageId = botRepliedMessageId(message) || undefined;

  const tgMsg: TelegramMessage = {
    accountId: account.accountId,
    threadId: chatId,
    threadType,
    senderId: fromId,
    senderName: fromName,
    messageId,
    content,
    msgType,
    timestamp,
    isSelf: false, // Bot never sends via polling
    attachments,
    replyToMessageId,
    topicId: topicId || undefined,
  };

  // Save to DB
  const quoteData = await saveMessage(tgMsg, account.botToken, threadName);
  // The Bot API lists only the admins of a group: everyone else is known from what they write
  if (isGroup && message.from) rememberBotGroupMember(account.accountId, chatId, message.from);

  // Download media (background, non-blocking). Photos: the largest size. Mention / album markers come after the media
  // items, so the last attachment is not always the largest photo.
  const downloadAtt = botDownloadAttachment(msgType, attachments);
  if (downloadAtt?.file_id) {
    const fileId = downloadAtt.file_id;
    const fileName = downloadAtt.file_name || `${msgType}_${messageId}`;
    downloadBotMedia(account.botToken, fileId, fileName, msgType, account.accountId, messageId, chatId).catch(err => {
      Logger.warn(`[TelegramBotChannel] Media download failed: ${err.message}`);
    });
  }

  // Broadcast event to UI. No topicId here: the renderer files a message that has one under that topic's own cache, and a
  // bot chat has no topic view, so it would vanish from the open chat. The row keeps topic_id (API reads / events).
  EventBroadcaster.emit('event:message', {
    zaloId: account.accountId,
    channel: 'telegram_bot',
    message: {
      channel: 'telegram_bot',
      type: threadType,
      threadId: chatId,
      isSelf: false,
      data: {
        uidFrom: fromId,
        idTo: chatId,
        msgId: messageId,
        content,
        preview: getTelegramMessagePreview(msgType, content),
        msgType,
        channel: 'telegram_bot',
        isChannel,
        chatType: String(message.chat?.type || ''),
        ts: String(timestamp),
        dName: fromName,
        attachments,
        ...eventReply(replyToMessageId, quoteData),
      },
    },
  });
  followBotPollMessage(account.accountId, chatId, messageId, attachments);

  Logger.log(`[TelegramBotChannel] ${account.accountId}: msg from ${fromName} in ${chatId}: ${content.slice(0, 50)}`);
}

// ─── Database ────────────────────────────────────────────────────────────────

/** The answered message in event:message, as the personal account sends it: without it the quote only shows once the chat is opened again. */
function eventReply(replyToMessageId?: string, quoteData?: string): { replyToId?: string; quoteData?: string } {
  return replyToMessageId ? { replyToId: replyToMessageId, ...(quoteData ? { quoteData } : {}) } : {};
}

/** Stores the message; returns the quote stored with it (quote_data), for the event that announces it. */
async function saveMessage(msg: TelegramMessage, botToken?: string, threadName = ''): Promise<string | undefined> {
  const db = DatabaseService.getInstance();
  if (!db) return undefined;

  let quoteData: string | undefined;
  try {
    // Save to unified messages table
    const displayContent = msg.content || botMediaLabel(msg.msgType);

    // Resolve quote_data if this is a reply
    if (msg.replyToMessageId) {
      try {
        // msg_id is only unique inside one chat; thread + channel also pin the unique index (no scan of the chat)
        const orig = db.queryOne<any>(
          `SELECT content, msg_type, sender_id FROM messages WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_bot'`,
          [msg.replyToMessageId, msg.accountId, msg.threadId]
        );
        if (orig) {
          quoteData = JSON.stringify({
            msgId: msg.replyToMessageId,
            msg: orig.content || '',
            senderId: orig.sender_id || '',
            msgType: orig.msg_type || 'text',
          });
        }
      } catch {}
    }

    db.run(`
      INSERT OR IGNORE INTO messages
        (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, status, channel, reply_to_id, quote_data, topic_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'telegram_bot', ?, ?, ?)
    `, [
      msg.messageId,
      msg.accountId,
      msg.threadId,
      msg.threadType,
      msg.senderId,
      displayContent,
      msg.msgType,
      msg.timestamp,
      msg.isSelf ? 1 : 0,
      JSON.stringify(msg.attachments || []),
      msg.isSelf ? 'sent' : 'received',
      msg.replyToMessageId || null,
      quoteData || null,
      msg.topicId || null,
    ]);

    // Store the original caption in messages; use a stable media label for the
    // conversation row so a phone number caption cannot masquerade as text.
    const preview = getTelegramMessagePreview(msg.msgType, msg.content);

    // Update contacts
    db.run(`
      INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message, last_message_time, channel)
      VALUES (?, ?, ?, '', 0, ?, ?, ?, ?, 'telegram_bot')
      ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
        display_name = CASE WHEN excluded.display_name != '' AND contacts.display_name = '' THEN excluded.display_name ELSE contacts.display_name END,
        contact_type = CASE WHEN excluded.contact_type = 'group' THEN 'group' ELSE contacts.contact_type END,
        last_message = excluded.last_message,
        last_message_time = excluded.last_message_time,
        unread_count = contacts.unread_count + excluded.unread_count,
        channel = 'telegram_bot'
    `, [
      msg.accountId, msg.threadId, threadName || msg.senderName,
      msg.threadType === 1 ? 'group' : 'user',
      msg.isSelf ? 0 : 1, preview, msg.timestamp,
    ]);

    // Fetch avatar for a new contact (background)
    if (!msg.isSelf) {
      fetchBotContactAvatar(msg.accountId, msg.threadId, msg.senderName, botToken).catch(() => {});
    }
  } catch (err: any) {
    Logger.error(`[TelegramBotChannel] saveMessage error: ${err.message}`);
  }
  return quoteData;
}

// ─── Contact Avatar (Bot API) ────────────────────────────────────────────────

/**
 * Fetch avatar cho contact qua Bot API (getUserProfilePhotos)
 */
async function fetchBotContactAvatar(
  accountId: string,
  chatId: string,
  senderName: string,
  botToken: string,
): Promise<void> {
  const db = DatabaseService.getInstance();
  if (!db) return;

  try {
    // Check whether it already has an avatar
    const existing = db.queryOne<any>(
      `SELECT avatar_url FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_bot'`,
      [accountId, chatId]
    );
    if (existing?.avatar_url) {
      markAvatarSuccess(accountId, chatId);
      return;
    }

    // Check cache
    if (!shouldFetchAvatar(accountId, chatId)) return;
    markAvatarFetched(accountId, chatId);

    // Bot API: getUserProfilePhotos
    try {
      const res = await axios.get(`${TELEGRAM_API}/bot${botToken}/getUserProfilePhotos`, {
        params: { user_id: chatId, limit: 1 },
        timeout: REQUEST_TIMEOUT,
      });

      if (res.data?.ok && res.data?.result?.photos?.length > 0) {
        const photo = res.data.result.photos[0];
        const fileId = photo[photo.length - 1]?.file_id; // Get the largest size
        if (fileId) {
          // Get file path
          const fileRes = await axios.get(`${TELEGRAM_API}/bot${botToken}/getFile`, {
            params: { file_id: fileId },
            timeout: REQUEST_TIMEOUT,
          });
          if (fileRes.data?.ok && fileRes.data?.result?.file_path) {
            const filePath = fileRes.data.result.file_path;
            const downloadUrl = `${TELEGRAM_API}/file/bot${botToken}/${filePath}`;
            const response = await axios.get(downloadUrl, { responseType: 'arraybuffer', timeout: 30000 });
            const buffer = Buffer.from(response.data);
            if (buffer.length > 0) {
              const filename = `telegram_bot_avatar_${chatId}_${Date.now()}.jpg`;
              const localPath = await saveAvatarToDisk(buffer, filename);
              if (localPath) {
                const normalized = localPath.replace(/\\/g, '/');
                const mediaUrl = 'local-media://' + (normalized.startsWith('/') ? normalized : '/' + normalized);
                db.run(`UPDATE contacts SET avatar_url = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_bot'`,
                  [mediaUrl, accountId, chatId]);
                EventBroadcaster.emit('db:unreadChanged', { zaloId: accountId, source: 'bot_avatar_user' });
              }
            }
          }
        }
      }
    } catch {}

    // Also try to get chat photo for groups
    try {
      const chatRes = await axios.get(`${TELEGRAM_API}/bot${botToken}/getChat`, {
        params: { chat_id: chatId },
        timeout: REQUEST_TIMEOUT,
      });
      if (chatRes.data?.ok && chatRes.data?.result?.photo) {
        const photoId = chatRes.data.result.photo.small_file_id;
        const fileRes = await axios.get(`${TELEGRAM_API}/bot${botToken}/getFile`, {
          params: { file_id: photoId },
          timeout: REQUEST_TIMEOUT,
        });
        if (fileRes.data?.ok && fileRes.data?.result?.file_path) {
          const downloadUrl = `${TELEGRAM_API}/file/bot${botToken}/${fileRes.data.result.file_path}`;
          const response = await axios.get(downloadUrl, { responseType: 'arraybuffer', timeout: 30000 });
          const buffer = Buffer.from(response.data);
          if (buffer.length > 0) {
            const filename = `telegram_bot_avatar_${chatId}_${Date.now()}.jpg`;
            const localPath = await saveAvatarToDisk(buffer, filename);
            if (localPath) {
              const normalized = localPath.replace(/\\/g, '/');
              const mediaUrl = 'local-media://' + (normalized.startsWith('/') ? normalized : '/' + normalized);
              db.run(`UPDATE contacts SET avatar_url = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_bot'`,
                [mediaUrl, accountId, chatId]);
                EventBroadcaster.emit('db:unreadChanged', { zaloId: accountId, source: 'bot_avatar_group' });
            }
          }
        }
      }
    } catch {}
  } catch {}
}

// ─── Media Download (Bot API) ────────────────────────────────────────────────

/**
 * Download media from the Telegram Bot API via getFile.
 * Bot API: getFile(file_id) → file_path → download URL
 */
async function downloadBotMedia(
  botToken: string,
  fileId: string,
  filename: string,
  msgType: string,
  accountId: string,
  messageId: string,
  threadId: string,
): Promise<Record<string, string>> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await downloadBotMediaOnce(botToken, fileId, filename, msgType, accountId, messageId, threadId);
    } catch (error: any) {
      lastError = error;
      if (attempt < 3) {
        Logger.warn(`[TelegramBotChannel] Media download retry ${attempt}/3 msg=${messageId}: ${error?.message || String(error)}`);
        await new Promise(resolve => setTimeout(resolve, 1_000 * attempt));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'Media download failed'));
}

async function downloadBotMediaOnce(
  botToken: string,
  fileId: string,
  filename: string,
  msgType: string,
  accountId: string,
  messageId: string,
  threadId: string,
): Promise<Record<string, string>> {
  const db = DatabaseService.getInstance();
  if (!db) throw new Error('Database unavailable');

  try {
    // Step 1: Get file path from Telegram
    const fileRes = await axios.get(`${TELEGRAM_API}/bot${botToken}/getFile`, {
      params: { file_id: fileId },
      timeout: REQUEST_TIMEOUT,
    });

    if (!fileRes.data?.ok || !fileRes.data?.result?.file_path) {
      throw new Error(`getFile failed for ${fileId}`);
    }

    const filePath = fileRes.data.result.file_path;

    // Step 2: Download file
    const downloadUrl = `${TELEGRAM_API}/file/bot${botToken}/${filePath}`;
    const response = await axios.get(downloadUrl, {
      responseType: 'arraybuffer',
      timeout: 60000,
    });

    const buffer = Buffer.from(response.data);
    if (buffer.length === 0) throw new Error('Downloaded Telegram media is empty');

    // Step 3: Save to disk
    const ext = getMediaExtension(msgType, filePath || filename);
    const safeFilename = `${accountId}_${threadId}_${messageId}${ext}`;
    const localPath = await saveMediaToDisk(buffer, safeFilename, msgType);
    if (!localPath) throw new Error('Could not save Telegram media');

    // Step 4: the row and the open chats get the path
    const localPaths = rememberBotMedia(accountId, threadId, messageId, msgType, localPath);

    Logger.log(`[TelegramBotChannel] Downloaded ${msgType} for msg ${messageId}: ${localPath}`);
    return localPaths;
  } catch (err: any) {
    Logger.warn(`[TelegramBotChannel] downloadBotMedia error: ${err.message}`);
    throw err;
  }
}

/** The file of a stored message is on disk now: its path goes to the row and to the open chats (employees too). */
function rememberBotMedia(accountId: string, chatId: string, messageId: string, msgType: string, localPath: string): Record<string, string> {
  const localPaths: Record<string, string> = {};
  if (msgType === 'photo') localPaths.main = localPath;
  else if (msgType === 'video') localPaths.video = localPath;
  else if (msgType === 'audio' || msgType === 'voice') localPaths.voice = localPath;
  else localPaths.file = localPath;

  DatabaseService.getInstance().run(
    `UPDATE messages SET local_paths = ? WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_bot'`,
    [JSON.stringify(localPaths), messageId, accountId, chatId]
  );
  EventBroadcaster.emit('event:localPath', { zaloId: accountId, msgId: messageId, threadId: chatId, localPaths });
  return localPaths;
}

export type BotMediaDownloadResult = { success: boolean; localPath?: string; localPaths?: Record<string, string>; error?: string };

/** On-demand downloads in flight: callers asking for the same message share one download. */
const mediaDownloadsInFlight = new Map<string, Promise<BotMediaDownloadResult>>();

/**
 * Download the media of one stored bot message now and wait for it (API v1 GET …/media). The inbound path only tries in
 * the background, so a message whose download failed then, or whose file was removed, never got its file back.
 * Bot API getFile serves files up to 20 MB.
 */
export function downloadMessageMedia(accountId: string, chatId: string, messageId: string): Promise<BotMediaDownloadResult> {
  const key = `${accountId}:${chatId}:${messageId}`;
  const running = mediaDownloadsInFlight.get(key);
  if (running) return running;
  const task = downloadMessageMediaNow(accountId, chatId, messageId)
    .finally(() => mediaDownloadsInFlight.delete(key));
  mediaDownloadsInFlight.set(key, task);
  return task;
}

async function downloadMessageMediaNow(accountId: string, chatId: string, messageId: string): Promise<BotMediaDownloadResult> {
  const bot = registeredAccounts.get(accountId);
  // Worded like the other offline errors so the API answers 409 ACCOUNT_OFFLINE
  if (!bot?.botToken) return { success: false, error: tr('Tài khoản chưa kết nối') };
  const db = DatabaseService.getInstance();
  if (!db) return { success: false, error: 'Database unavailable' };
  // channel pinned too: the lookup seeks the unique (msg_id, owner, channel, thread) index instead of scanning the chat
  const row = db.queryOne<any>(
    `SELECT msg_type, attachments FROM messages WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_bot'`,
    [messageId, accountId, chatId],
  );
  if (!row) return { success: false, error: tr('Không tìm thấy tin nhắn') };
  let attachments: any[] = [];
  try {
    const parsed = JSON.parse(row.attachments || '[]');
    attachments = Array.isArray(parsed) ? parsed : [];
  } catch { attachments = []; }
  const msgType = String(row.msg_type || 'file');
  const target = botDownloadAttachment(msgType, attachments);
  if (!target) return { success: false, error: tr('Không tìm thấy tệp của tin nhắn') };
  try {
    const localPaths = await downloadBotMedia(bot.botToken, String(target.file_id), target.file_name || `${msgType}_${messageId}`, msgType, accountId, messageId, chatId);
    return { success: true, localPath: localPaths.main || localPaths.video || localPaths.voice || localPaths.file, localPaths };
  } catch (err: any) {
    return { success: false, error: err?.response?.data?.description || err?.message || String(err) };
  }
}

function getMediaExtension(msgType: string, filename: string): string {
  if (msgType === 'photo') return '.jpg';
  if (msgType === 'video') return '.mp4';
  if (msgType === 'audio' || msgType === 'voice') return '.ogg';
  if (msgType === 'sticker') {
    const lowerName = filename.toLowerCase();
    if (lowerName.endsWith('.tgs')) return '.tgs';
    if (lowerName.endsWith('.webm')) return '.webm';
    if (lowerName.endsWith('.mp4')) return '.mp4';
    return '.webp';
  }
  // File: get from filename
  const dot = filename.lastIndexOf('.');
  if (dot > 0) return filename.substring(dot);
  return '.bin';
}

async function saveAvatarToDisk(buffer: Buffer, filename: string): Promise<string | null> {
  try {
    const baseDir = FileStorageService.getBaseDir();
    const avatarsDir = path.join(baseDir, '_avatars', 'telegram');
    await fs.promises.mkdir(avatarsDir, { recursive: true });
    const filePath = path.join(avatarsDir, filename);
    await writeMediaFile(filePath, buffer);
    return filePath;
  } catch {
    return null;
  }
}

/** Where the file of a message goes (the folder is made when missing): `<media>/<account>/<kind>/<filename>`. */
async function botMediaTarget(filename: string, msgType: string): Promise<string> {
  let subfolder = 'files';
  if (msgType === 'photo') subfolder = 'images';
  else if (msgType === 'video') subfolder = 'videos';
  else if (msgType === 'audio') subfolder = 'voices';
  else if (msgType === 'sticker') subfolder = 'stickers';

  // Extract accountId from filename (format: accountId_threadId_msgId.ext)
  const accountId = filename.split('_')[0] || 'unknown';
  const mediaDir = path.join(FileStorageService.getBaseDir(), accountId, subfolder);
  await fs.promises.mkdir(mediaDir, { recursive: true });
  return path.join(mediaDir, filename);
}

async function saveMediaToDisk(buffer: Buffer, filename: string, msgType: string): Promise<string | null> {
  try {
    const filePath = await botMediaTarget(filename, msgType);
    await writeMediaFile(filePath, buffer);
    return filePath;
  } catch {
    return null;
  }
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Send a message through the Telegram Bot
 */
export interface TelegramBotSendMessageParams {
  accountId: string;
  chatId: string;
  text: string;
  parseMode?: string;
  /** Native Telegram reply_markup payload (ReplyKeyboardMarkup/InlineKeyboardMarkup). */
  replyMarkup?: Record<string, any>;
  mentions?: Array<{ uid: string; pos: number; len: number }>;
  /** Forum topic to post into (Bot API message_thread_id); empty = the chat's main timeline (General). */
  messageThreadId?: string;
  /** Message of the same chat this one answers (see botReplyParameters). */
  replyToMessageId?: string;
}

/**
 * Sends a Bot API message.  Keep the positional overload for existing IPC
 * callers while also accepting the object form used by the workflow engine.
 */
export async function sendMessage(
  accountOrParams: string | TelegramBotSendMessageParams,
  legacyChatId?: string,
  legacyText?: string,
  legacyParseMode?: string,
): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const params: TelegramBotSendMessageParams = typeof accountOrParams === 'string'
    ? { accountId: accountOrParams, chatId: legacyChatId || '', text: legacyText || '', parseMode: legacyParseMode }
    : accountOrParams;
  const { accountId, chatId, text, parseMode, replyMarkup, mentions, messageThreadId, replyToMessageId } = params;
  const bot = registeredAccounts.get(accountId);
  if (!bot?.botToken) return botOffline();

  try {
    const payload: Record<string, any> = { chat_id: chatId, text };
    const messageThread = botThreadId(messageThreadId);
    if (messageThread) payload.message_thread_id = messageThread;
    const reply = botReplyParameters(replyToMessageId);
    if (reply) payload.reply_parameters = reply;
    const mentionAttachments = (mentions || [])
      .map((mention) => ({
        type: 'telegram_mention',
        offset: Math.max(0, Number(mention.pos || 0)),
        length: Math.max(0, Number(mention.len || 0)),
        user_id: String(mention.uid || ''),
      }))
      .filter((mention) => mention.user_id && mention.length > 0 && mention.offset + mention.length <= text.length);
    // Bot API text_mention needs a complete User object. A tg://user link is
    // the supported portable equivalent when the composer only has the ID.
    if (mentionAttachments.length > 0) {
      payload.entities = mentionAttachments.map((mention) => ({
        type: 'text_link',
        offset: mention.offset,
        length: mention.length,
        url: `tg://user?id=${mention.user_id}`,
      }));
    } else if (parseMode) {
      payload.parse_mode = parseMode;
    }
    if (replyMarkup) payload.reply_markup = replyMarkup;

    const sentAt = Date.now();
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendMessage`, payload, {
      timeout: REQUEST_TIMEOUT,
    });

    // Validate response
    if (!res.data?.ok) {
      Logger.warn(`[TelegramBot] sendMessage failed: ${res.data?.description || 'unknown error'}`);
      return { success: false, error: res.data?.description || 'Telegram API error' };
    }

    const result = res.data?.result;
    const msgId = result?.message_id ? String(result.message_id) : '';

    if (!msgId) {
      // Message was sent but we didn't get a message_id back
      Logger.warn(`[TelegramBot] sendMessage: no message_id in response, result=${JSON.stringify(result)}`);
      return { success: true }; // Still success, but without msgId
    }

    // Detect threadType: Telegram group/channel IDs are negative
    const threadType = chatId.startsWith('-') ? 1 : 0;
    // Server time of the message (Bot API `date`), not the machine's time: a machine running a few seconds fast would let a customer's immediate reply sort before it
    const sentTimestamp = telegramSentTimestamp(result, sentAt);

    // Save sent message to DB
    const answered = botRepliedMessageId(result) || undefined;
    const quoteData = await saveMessage({
      accountId,
      threadId: chatId,
      threadType,
      senderId: accountId,
      senderName: bot.botFirstName,
      messageId: msgId,
      content: text,
      msgType: 'text',
      timestamp: sentTimestamp,
      isSelf: true,
      attachments: mentionAttachments,
      // The topic and the reply Telegram actually made (the result says so), not merely the ones asked for
      topicId: BotIngress.botMessageTopicId(result) || undefined,
      replyToMessageId: answered,
    });

    // Emit event so UI updates (self-sent messages won't come via polling)
    EventBroadcaster.emit('event:message', {
      zaloId: accountId,
      channel: 'telegram_bot',
      message: {
        channel: 'telegram_bot',
        type: threadType,
        threadId: chatId,
        isSelf: true,
        data: {
          uidFrom: accountId,
          idTo: chatId,
          msgId,
          content: text,
          preview: text,
          msgType: 'text',
          channel: 'telegram_bot',
          ts: String(sentTimestamp),
          dName: bot.botFirstName,
          attachments: mentionAttachments,
          ...eventReply(answered, quoteData),
        },
      },
    });

    return { success: true, messageId: msgId };
  } catch (err: any) {
    Logger.error(`[TelegramBot] sendMessage error: ${err.message}`);
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Helper: save a self-sent bot message to DB and emit event for UI.
 */
async function saveSentBotMessage(
  accountId: string,
  chatId: string,
  msgId: string,
  content: string,
  msgType: string,
  attachments: any[] = [],
  /** Bot API result (`result`): take the server `date` as the message's time */
  sentResult?: any,
  /** The event tells workflows to leave this message alone (forwardMessage). */
  fromWorkflow = false,
): Promise<void> {
  if (!msgId) return;
  const threadType = chatId.startsWith('-') ? 1 : 0;
  const bot = registeredAccounts.get(accountId);
  const botName = bot?.botFirstName || 'Bot';
  const sentTimestamp = telegramSentTimestamp(sentResult);
  const answered = botRepliedMessageId(sentResult) || undefined;

  const quoteData = await saveMessage({
    accountId,
    threadId: chatId,
    threadType,
    senderId: accountId,
    senderName: botName,
    messageId: msgId,
    content: content || '',
    msgType,
    timestamp: sentTimestamp,
    isSelf: true,
    attachments,
    topicId: BotIngress.botMessageTopicId(sentResult) || undefined,
    replyToMessageId: answered,
    // A chat Deplao has not seen before gets its own name, not the bot's
  }, undefined, String(sentResult?.chat?.title || '') || botPersonName(sentResult?.chat));

  try {
    EventBroadcaster.emit('event:message', {
      zaloId: accountId,
      channel: 'telegram_bot',
      message: {
        channel: 'telegram_bot',
        type: threadType,
        threadId: chatId,
        isSelf: true,
        ...(fromWorkflow ? { _fromWorkflow: true } : {}),
        data: {
          uidFrom: accountId,
          idTo: chatId,
          msgId,
          content: content || '',
          preview: getTelegramMessagePreview(msgType, content || ''),
          msgType,
          channel: 'telegram_bot',
          ts: String(sentTimestamp),
          dName: botName,
          attachments,
          ...eventReply(answered, quoteData),
        },
      },
    });
  } catch {}
  followBotPollMessage(accountId, chatId, msgId, attachments);
}

/**
 * A bot never gets its own messages back, so the file of one it sent is kept from here, where received files go. A file of this machine is
 * copied: the original may be moved, or be needed after the message is deleted, and there is no 20 MB limit as for a download. A link and a
 * GIF (Telegram turns it into a video) are downloaded instead. Runs behind the send: a failure is logged, never reported as a failed send.
 */
async function keepSentBotFile(accountId: string, chatId: string, msgId: string, msgType: string, attachments: any[], sentPath: string): Promise<void> {
  if (!msgId) return;
  try {
    if (!isWebLink(sentPath) && msgType !== 'gif') {
      const source = resolveBotUploadPath(sentPath);
      const ext = path.extname(source).toLowerCase() || getMediaExtension(msgType, '');
      const target = await botMediaTarget(`${accountId}_${chatId}_${msgId}${ext}`, msgType);
      await copyMediaFile(source, target);
      rememberBotMedia(accountId, chatId, msgId, msgType, target);
      return;
    }
    const bot = registeredAccounts.get(accountId);
    const file = botDownloadAttachment(msgType, attachments);
    if (!bot || !file) return;
    await downloadBotMedia(bot.botToken, file.file_id, file.file_name || `${msgType}_${msgId}`, msgType, accountId, msgId, chatId);
  } catch (err: any) {
    Logger.warn(`[TelegramBot] ${accountId}: file of sent message ${msgId} not kept: ${err?.message}`);
  }
}

/** One file message the bot just sent: saved and announced like any message, then its file is kept. */
async function saveSentBotFile(
  accountId: string, chatId: string, msgId: string, content: string, msgType: string, attachments: any[], sentResult: any, sentPath: string,
): Promise<void> {
  await saveSentBotMessage(accountId, chatId, msgId, content, msgType, attachments, sentResult);
  void keepSentBotFile(accountId, chatId, msgId, msgType, attachments, sentPath);
}

/**
 * Save + emit an event for one photo message the bot just sent (sendPhoto or one item of sendMediaGroup).
 * Returns the message_id ('' when Telegram returns no id).
 */
async function recordSentBotPhoto(accountId: string, chatId: string, bot: BotAccount, result: any, caption?: string): Promise<string> {
    // Telegram photo response: result.message_id exists at top level
    const msgId = result?.message_id ? String(result.message_id) : '';
    if (!msgId) {
      Logger.warn(`[TelegramBot] sendPhoto: no message_id in response, result=${JSON.stringify(result).slice(0, 200)}`);
    }

    // Save sent photo to DB and emit event
    if (msgId) {
      const threadType = chatId.startsWith('-') ? 1 : 0;
      const sentTimestamp = telegramSentTimestamp(result); // server time (`date`), not the machine's time
      // Extract photo attachments from API response
      const photoAttachments = (result?.photo || []).map((p: any) => ({
        type: 'photo',
        file_id: p.file_id,
        file_unique_id: p.file_unique_id,
        width: p.width,
        height: p.height,
        file_size: p.file_size,
      }));
      // Items of one sendMediaGroup share a media_group_id: the same album marker as a received album, so they show as one
      photoAttachments.push(...botAlbumAttachments(result));
      const answered = botRepliedMessageId(result) || undefined;
      const quoteData = await saveMessage({
        accountId,
        threadId: chatId,
        threadType,
        senderId: accountId,
        senderName: bot.botFirstName,
        messageId: msgId,
        content: caption || '',
        msgType: 'photo',
        timestamp: sentTimestamp,
        isSelf: true,
        attachments: photoAttachments,
        topicId: BotIngress.botMessageTopicId(result) || undefined,
        replyToMessageId: answered,
      });

      // Emit event FIRST so UI adds message to store
      try {
        const { EventBroadcaster } = require('../../event/EventBroadcaster');
        EventBroadcaster.emit('event:message', {
          zaloId: accountId,
          channel: 'telegram_bot',
          message: {
            channel: 'telegram_bot',
            type: threadType,
            threadId: chatId,
            isSelf: true,
            data: {
              uidFrom: accountId,
              idTo: chatId,
              msgId,
              content: caption || '',
              preview: getTelegramMessagePreview('photo', caption || ''),
              msgType: 'photo',
              channel: 'telegram_bot',
              ts: String(sentTimestamp),
              dName: bot.botFirstName,
              attachments: photoAttachments,
              ...eventReply(answered, quoteData),
            },
          },
        });
      } catch {}

      // Download photo AFTER event is emitted (so message is in store when localPath arrives)
      const largestPhoto = botDownloadAttachment('photo', photoAttachments);
      if (largestPhoto) {
        downloadBotMedia(bot.botToken, largestPhoto.file_id, `photo_${msgId}.jpg`, 'photo', accountId, msgId, chatId).catch(() => {});
      }
    }

    return msgId;
}

/**
 * Send a photo through the Telegram Bot
 */
export async function sendPhoto(accountId: string, chatId: string, photoPath: string, caption?: string, messageThreadId?: string, replyToMessageId?: string): Promise<{ success: boolean; messageId?: string; error?: string }> {
  const bot = registeredAccounts.get(accountId);
  if (!bot?.botToken) return botOffline();

  try {
    const FormDataNode = require('form-data');
    const form = new FormDataNode();
    form.append('chat_id', chatId);
    appendBotThread(form, messageThreadId);
    appendBotReply(form, replyToMessageId);
    appendBotUpload(form, 'photo', photoPath);
    if (caption) form.append('caption', caption);

    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendPhoto`, form, {
      headers: form.getHeaders(),
      timeout: REQUEST_TIMEOUT,
    });

    Logger.log(`[TelegramBot] sendPhoto response: ok=${res.data?.ok}, message_id=${res.data?.result?.message_id}, result_keys=${Object.keys(res.data?.result || {}).join(',')}`);

    if (!res.data?.ok) {
      return { success: false, error: res.data?.description || 'Telegram API error' };
    }

    const msgId = await recordSentBotPhoto(accountId, chatId, bot, res.data?.result, caption);
    return { success: true, messageId: msgId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/** Telegram media groups hold 2–10 items. */
const BOT_ALBUM_MAX = 10;

/**
 * Send several photos as one album (sendMediaGroup), the caption on the first photo: Telegram shows the caption
 * below the album. Each photo in the album is a separate message in the DB (as when an album is received).
 */
export async function sendPhotoAlbum(
  accountId: string,
  chatId: string,
  photoPaths: string[],
  caption?: string,
  messageThreadId?: string,
  replyToMessageId?: string,
): Promise<{ success: boolean; messageId?: string; messageIds?: string[]; error?: string }> {
  const photos = photoPaths.filter(Boolean);
  if (photos.length === 0) return { success: false, error: tr('Không có ảnh để gửi') };
  if (photos.length === 1) return sendPhoto(accountId, chatId, photos[0], caption, messageThreadId, replyToMessageId);
  const bot = registeredAccounts.get(accountId);
  if (!bot?.botToken) return botOffline();

  try {
    const FormDataNode = require('form-data');
    const messageIds: string[] = [];
    for (let start = 0; start < photos.length; start += BOT_ALBUM_MAX) {
      const chunk = photos.slice(start, start + BOT_ALBUM_MAX);
      const chunkCaption = start === 0 ? caption : undefined;
      // Only the first part of a long album answers the message; the rest follow it
      const chunkReply = start === 0 ? replyToMessageId : undefined;
      if (chunk.length === 1) {
        // sendMediaGroup needs at least 2 items.
        const single = await sendPhoto(accountId, chatId, chunk[0], chunkCaption, messageThreadId, chunkReply);
        if (!single.success) return { success: false, error: single.error, messageIds };
        if (single.messageId) messageIds.push(single.messageId);
        continue;
      }
      const form = new FormDataNode();
      form.append('chat_id', chatId);
      appendBotThread(form, messageThreadId);
      appendBotReply(form, chunkReply);
      const media = chunk.map((photoPath, index) => {
        const item: Record<string, string> = { type: 'photo' };
        if (photoPath.startsWith('http://') || photoPath.startsWith('https://')) {
          item.media = photoPath;
        } else {
          const field = `photo${index}`;
          appendBotUpload(form, field, photoPath);
          item.media = `attach://${field}`;
        }
        if (index === 0 && chunkCaption) item.caption = chunkCaption;
        return item;
      });
      form.append('media', JSON.stringify(media));
      const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendMediaGroup`, form, {
        headers: form.getHeaders(),
        timeout: REQUEST_TIMEOUT,
      });
      if (!res.data?.ok) {
        return { success: false, error: res.data?.description || 'Telegram API error', messageIds };
      }
      for (const message of (Array.isArray(res.data?.result) ? res.data.result : [])) {
        const msgId = await recordSentBotPhoto(accountId, chatId, bot, message, message?.caption || undefined);
        if (msgId) messageIds.push(msgId);
      }
    }
    Logger.log(`[TelegramBot] sendPhotoAlbum chat=${chatId} items=${photos.length} messages=${messageIds.length}`);
    return { success: true, messageId: messageIds[0], messageIds };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Send a video through the Telegram Bot
 */
export async function sendVideo(accountId: string, chatId: string, videoPath: string, caption?: string, messageThreadId?: string, replyToMessageId?: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot?.botToken) return botOffline();
  try {
    const fs = require('fs');
    const FormDataNode = require('form-data');
    const form = new FormDataNode();
    form.append('chat_id', chatId);
    appendBotThread(form, messageThreadId);
    appendBotReply(form, replyToMessageId);
    appendBotUpload(form, 'video', videoPath);
    if (caption) form.append('caption', caption);
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendVideo`, form, {
      headers: form.getHeaders(),
      timeout: REQUEST_TIMEOUT,
    });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    const msgId = res.data?.result?.message_id ? String(res.data.result.message_id) : '';
    if (msgId) {
      const videoAttachments = res.data?.result?.video ? [{
        type: 'video', file_id: res.data.result.video.file_id,
        file_unique_id: res.data.result.video.file_unique_id,
        width: res.data.result.video.width, height: res.data.result.video.height,
        duration: res.data.result.video.duration, file_size: res.data.result.video.file_size,
      }] : [];
      await saveSentBotFile(accountId, chatId, msgId, caption || '', 'video', videoAttachments, res.data?.result, videoPath);
    }
    return { success: true, messageId: msgId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Send a document/file through the Telegram Bot
 */
export async function sendDocument(accountId: string, chatId: string, filePath: string, caption?: string, messageThreadId?: string, replyToMessageId?: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot?.botToken) return botOffline();
  try {
    const fs = require('fs');
    const FormDataNode = require('form-data');
    const form = new FormDataNode();
    form.append('chat_id', chatId);
    appendBotThread(form, messageThreadId);
    appendBotReply(form, replyToMessageId);
    appendBotUpload(form, 'document', filePath);
    if (caption) form.append('caption', caption);
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendDocument`, form, {
      headers: form.getHeaders(),
      timeout: REQUEST_TIMEOUT,
    });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    const msgId = res.data?.result?.message_id ? String(res.data.result.message_id) : '';
    if (msgId) {
      const docAttachments = res.data?.result?.document ? [{
        type: 'file', file_id: res.data.result.document.file_id,
        file_unique_id: res.data.result.document.file_unique_id,
        file_name: res.data.result.document.file_name,
        mime_type: res.data.result.document.mime_type,
        file_size: res.data.result.document.file_size,
      }] : [];
      await saveSentBotFile(accountId, chatId, msgId, caption || '', 'file', docAttachments, res.data?.result, filePath);
    }
    return { success: true, messageId: msgId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Send audio through the Telegram Bot
 */
export async function sendAudio(accountId: string, chatId: string, audioPath: string, caption?: string, replyToMessageId?: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot?.botToken) return botOffline();
  try {
    const fs = require('fs');
    const FormDataNode = require('form-data');
    const form = new FormDataNode();
    form.append('chat_id', chatId);
    appendBotReply(form, replyToMessageId);
    appendBotUpload(form, 'audio', audioPath);
    if (caption) form.append('caption', caption);
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendAudio`, form, {
      headers: form.getHeaders(),
      timeout: REQUEST_TIMEOUT,
    });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    const msgId = res.data?.result?.message_id ? String(res.data.result.message_id) : '';
    if (msgId) {
      const audioAttachments = res.data?.result?.audio ? [{
        type: 'audio', file_id: res.data.result.audio.file_id,
        duration: res.data.result.audio.duration,
        title: res.data.result.audio.title,
        file_size: res.data.result.audio.file_size,
      }] : [];
      await saveSentBotFile(accountId, chatId, msgId, caption || '', 'audio', audioAttachments, res.data?.result, audioPath);
    }
    return { success: true, messageId: msgId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

// ─── Forward ─────────────────────────────────────────────────────────────────

export interface BotForwardOptions {
  /** A workflow sent it: the new message starts no workflow (one that also takes the bot's own messages would never stop). */
  fromWorkflow?: boolean;
}

function botForwardFailure(accountId: string, chatId: string, err: any): TelegramForwardResult {
  const call = err instanceof TelegramBotCallError ? err : new TelegramBotCallError(String(err?.message || err));
  const failure = telegramForwardFailure(call.message, call.status, (raw) => {
    if (call.status === 401 || call.status === 404) return tr('Token của bot không còn dùng được. Kết nối lại bot bằng token mới.');
    if (raw) return raw.replace(/^(?:Bad Request|Forbidden): /, '');
    return call.status ? tr('Telegram báo lỗi {{status}}', { status: call.status }) : tr('Không kết nối được tới Telegram. Kiểm tra mạng rồi thử lại.');
  });
  Logger.warn(`[TelegramBot] ${accountId}: forward to ${chatId} failed (${call.status}): ${call.message || failure.error}`);
  return { success: false, ...failure };
}

/** A bot never receives its own messages by polling: the copy Telegram made is saved and announced here, its file downloaded after that. */
async function saveForwardedBotMessage(
  accountId: string, chatId: string, msgId: string, message: BotMessageContent, options: BotForwardOptions, sentResult?: any,
): Promise<void> {
  await saveSentBotMessage(accountId, chatId, msgId, message.content, message.msgType, message.attachments, sentResult, options.fromWorkflow);
  const bot = registeredAccounts.get(accountId);
  const file = botDownloadAttachment(message.msgType, message.attachments);
  if (!bot || !file) return;
  downloadBotMedia(bot.botToken, file.file_id, file.file_name || `${message.msgType}_${msgId}`, message.msgType, accountId, msgId, chatId)
    .catch((err: any) => Logger.warn(`[TelegramBot] ${accountId}: file of forwarded message ${msgId}: ${err?.message}`));
}

/** The messages are out when this runs: a problem with their copies is logged, never reported as a failed forward (it would be sent again). */
async function keepForwardedCopy(accountId: string, chatId: string, save: () => Promise<void>): Promise<void> {
  try {
    await save();
  } catch (err: any) {
    Logger.warn(`[TelegramBot] ${accountId}: message forwarded to ${chatId} but not saved: ${err?.message}`);
  }
}

/**
 * Forward one message through Telegram: the copy says "Chuyển tiếp từ …".
 */
export async function forwardMessage(
  accountId: string, chatId: string, fromChatId: string, messageId: string, options: BotForwardOptions = {},
): Promise<TelegramForwardResult> {
  const id = telegramMessageNumber(messageId);
  if (id === null) return { success: false, error: tr('Tin nhắn này không còn trên Telegram'), sendAsCopy: true };
  let sent: any;
  try {
    sent = await callBotMethod(accountId, 'forwardMessage', { chat_id: chatId, from_chat_id: fromChatId, message_id: id });
  } catch (err: any) {
    return botForwardFailure(accountId, chatId, err);
  }
  const newId = sent?.message_id ? String(sent.message_id) : '';
  if (!newId) return { success: true };
  // The target may be given as @username: the row belongs to the chat Telegram names
  const targetChatId = String(sent.chat?.id || chatId);
  await keepForwardedCopy(accountId, targetChatId,
    () => saveForwardedBotMessage(accountId, targetChatId, newId, botMessageContent(sent), options, sent));
  return { success: true, messageId: newId, messageIds: [newId] };
}

/** Who wrote a stored message of a chat, for the "Chuyển tiếp từ …" card of its copy. */
function storedMessageSource(bot: BotAccount, chatId: string, row: StoredBotMessage): Parameters<typeof forwardedBotMessageContent>[1] {
  if (Number(row.is_sent) === 1) return { from_type: 'user', from_id: bot.accountId, from_name: bot.botFirstName || 'Bot' };
  const db = DatabaseService.getInstance();
  const name = (contactId: string) => String(db.queryOne<any>(
    `SELECT display_name FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_bot'`, [bot.accountId, contactId],
  )?.display_name || '');
  const senderId = String(row.sender_id || '');
  // A channel post has no person behind it: the channel is the source
  if (!senderId) return { from_type: 'channel', from_id: chatId, from_name: name(chatId) };
  const member = db.queryOne<any>(
    `SELECT display_name FROM page_group_member WHERE owner_zalo_id = ? AND group_id = ? AND member_id = ?`, [bot.accountId, chatId, senderId],
  );
  return { from_type: 'user', from_id: senderId, from_name: String(member?.display_name || '') || name(senderId) };
}

/**
 * Forward several messages of one chat in one call: an album stays an album (sending its photos one by one breaks it up).
 * Telegram answers with the new ids only, in the order of the old ones; messages that are gone are left out.
 */
export async function forwardMessages(
  accountId: string, chatId: string, fromChatId: string, messageIds: string[], options: BotForwardOptions = {},
): Promise<TelegramForwardResult> {
  if (messageIds.length === 1) return forwardMessage(accountId, chatId, fromChatId, messageIds[0], options);
  const numbers = messageIds.map(telegramMessageNumber);
  if (numbers.some(id => id === null)) return { success: false, error: tr('Tin nhắn này không còn trên Telegram'), sendAsCopy: true };
  // The Bot API wants the ids in strictly increasing order
  const ids = [...new Set(numbers as number[])].sort((a, b) => a - b);
  if (!ids.length) return { success: false, error: tr('Chưa chọn tin nhắn để chuyển tiếp') };
  if (ids.length > TELEGRAM_FORWARD_MAX) return { success: false, error: tr('Mỗi lần chuyển tiếp tối đa {{max}} tin', { max: TELEGRAM_FORWARD_MAX }) };
  let sent: any;
  try {
    sent = await callBotMethod(accountId, 'forwardMessages', { chat_id: chatId, from_chat_id: fromChatId, message_ids: ids });
  } catch (err: any) {
    return botForwardFailure(accountId, chatId, err);
  }
  const newIds: string[] = (Array.isArray(sent) ? sent : []).map((item: any) => String(item?.message_id || '')).filter(Boolean);
  const bot = registeredAccounts.get(accountId);
  // Which one is missing is not said, so the copies cannot be matched with their sources; a target given as @username is not named either
  if (newIds.length !== ids.length || !bot || !/^-?\d+$/.test(chatId)) {
    Logger.warn(`[TelegramBot] ${accountId}: ${newIds.length}/${ids.length} messages forwarded to ${chatId}, not shown in Deplao`);
  } else {
    for (let index = 0; index < ids.length; index += 1) {
      await keepForwardedCopy(accountId, chatId, async () => {
        const row = DatabaseService.getInstance().queryOne<StoredBotMessage>(
          `SELECT msg_id, sender_id, is_sent, content, msg_type, timestamp, attachments FROM messages
           WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_bot'`,
          [String(ids[index]), accountId, fromChatId],
        );
        if (!row) return;
        const message = forwardedBotMessageContent(row, storedMessageSource(bot, fromChatId, row), `fwd${newIds[0]}`);
        await saveForwardedBotMessage(accountId, chatId, newIds[index], message, options);
      });
    }
  }
  return { success: true, ...(newIds.length ? { messageId: newIds[0], messageIds: newIds } : {}) };
}

/**
 * Delete a message
 */
export async function deleteMessage(accountId: string, chatId: string, messageId: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/deleteMessage`, {
      chat_id: chatId,
      message_id: messageId,
    }, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok, error: res.data?.ok ? undefined : res.data?.description || 'Telegram API error' };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Set the bot's reaction on a message: like Telegram, it REPLACES the bot's previous reaction; an empty emoji removes it
 * (the Bot API wants an empty list for that, an emoji "" is rejected).
 */
export async function addReaction(accountId: string, chatId: string, messageId: string, emoji: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/setMessageReaction`, {
      chat_id: chatId,
      message_id: messageId,
      reaction: JSON.stringify(emoji ? [{ type: 'emoji', emoji }] : []),
    }, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok, error: res.data?.ok ? undefined : res.data?.description || 'Telegram API error' };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Pin a message
 */
export async function pinMessage(accountId: string, chatId: string, messageId: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/pinChatMessage`, {
      chat_id: chatId,
      message_id: messageId,
    }, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok, error: res.data?.ok ? undefined : res.data?.description || 'Telegram API error' };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Create a poll
 */
export async function sendPoll(accountId: string, chatId: string, question: string, options: string[]): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendPoll`, {
      chat_id: chatId,
      question,
      options: JSON.stringify(options),
      is_anonymous: false,
    }, { timeout: REQUEST_TIMEOUT });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    const result = res.data.result || {};
    const messageId = String(result.message_id || '');
    if (messageId) {
      await saveSentBotMessage(
        accountId,
        chatId,
        messageId,
        String(result.poll?.question || question),
        'telegram.poll',
        [normalizeBotPollAttachment(result.poll || { question, options })],
        result,
      );
    }
    return { success: true, messageId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Edit a message
 */
export async function editMessage(accountId: string, chatId: string, messageId: string, text: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/editMessageText`, {
      chat_id: chatId,
      message_id: messageId,
      text,
    }, { timeout: REQUEST_TIMEOUT });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    recordBotEdit(accountId, chatId, messageId, text);
    return { success: true };
  } catch (err: any) {
    // Telegram answers refusals with HTTP 400 + description ("message is not modified", "message can't be edited")
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Telegram sends a bot no update for its own edits: update the stored copy (API reads, search) the way the user-account
 * path does on UpdateEditMessage, tell the open chat (event:messageEdited skips a text it already shows), and let the
 * conversation row follow when it showed that message.
 */
function recordBotEdit(accountId: string, chatId: string, messageId: string, text: string): void {
  const db = DatabaseService.getInstance();
  if (!db) return;
  try {
    const row = db.queryOne<any>(
      `SELECT content, edit_history FROM messages WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_bot'`,
      [messageId, accountId, chatId],
    );
    if (!row || String(row.content || '') === text) return;
    let history: any[] = [];
    try {
      const parsed = JSON.parse(row.edit_history || '[]');
      history = Array.isArray(parsed) ? parsed : [];
    } catch { history = []; }
    if (row.content) history.push({ oldBody: String(row.content), editedAt: Date.now(), editCount: history.length + 1 });
    db.run(
      `UPDATE messages SET content = ?, is_edited = 1, edit_history = ? WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_bot'`,
      [text, JSON.stringify(history), messageId, accountId, chatId],
    );
    EventBroadcaster.emit('event:messageEdited', { zaloId: accountId, msgId: messageId, newText: text, threadId: chatId });
    refreshTelegramPreviewAfterEdit(db, { accountId, chatId, msgId: messageId, oldContent: String(row.content || ''), channel: 'telegram_bot' });
  } catch (err: any) {
    Logger.warn(`[TelegramBotChannel] recordBotEdit failed: ${err.message}`);
  }
}

/**
 * Send a sticker
 */
export async function sendSticker(accountId: string, chatId: string, stickerPath: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const fs = require('fs');
    const FormData = require('form-data');
    const form = new FormData();
    form.append('chat_id', chatId);
    appendBotUpload(form, 'sticker', stickerPath);
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendSticker`, form, {
      headers: form.getHeaders(), timeout: 30000,
    });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    const msgId = String(res.data?.result?.message_id || '');
    if (msgId) {
      const stickerAttachments = res.data?.result?.sticker ? [{
        type: 'sticker', is_sticker: true,
        sticker_format: res.data.result.sticker.is_animated ? 'tgs' : res.data.result.sticker.is_video ? 'webm' : 'webp',
        mime_type: res.data.result.sticker.is_animated ? 'application/x-tgsticker' : res.data.result.sticker.is_video ? 'video/webm' : 'image/webp',
        file_id: res.data.result.sticker.file_id,
        file_unique_id: res.data.result.sticker.file_unique_id,
        emoji: res.data.result.sticker.emoji,
      }] : [];
      await saveSentBotFile(accountId, chatId, msgId, '', 'sticker', stickerAttachments, res.data?.result, stickerPath);
    }
    return { success: true, messageId: msgId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/** Formats Telegram plays as a voice message (OGG / Opus, MP3, M4A); anything else would arrive as a plain file. */
const BOT_VOICE_FILE = /\.(ogg|oga|mp3|m4a)$/i;

/**
 * Send a voice message. A recording made in the app is WebM: it is converted first.
 */
export async function sendVoice(accountId: string, chatId: string, voicePath: string, caption?: string, replyToMessageId?: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  let note: PreparedVoiceNote | null = null;
  let kept: Promise<void> = Promise.resolve();
  try {
    const FormData = require('form-data');
    if (!isWebLink(voicePath) && !BOT_VOICE_FILE.test(voicePath)) note = await prepareOggVoiceNote(resolveBotUploadPath(voicePath));
    const sentPath = note?.path || voicePath;
    const form = new FormData();
    form.append('chat_id', chatId);
    appendBotReply(form, replyToMessageId);
    appendBotUpload(form, 'voice', sentPath);
    if (note?.durationSec) form.append('duration', String(note.durationSec));
    if (caption) form.append('caption', caption);
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendVoice`, form, {
      headers: form.getHeaders(), timeout: 30000,
    });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    const msgId = String(res.data?.result?.message_id || '');
    if (msgId) {
      const voiceAttachments = res.data?.result?.voice ? [{
        type: 'voice', file_id: res.data.result.voice.file_id,
        duration: res.data.result.voice.duration,
        file_size: res.data.result.voice.file_size,
      }] : [];
      await saveSentBotMessage(accountId, chatId, msgId, caption || '', 'voice', voiceAttachments, res.data?.result);
      kept = keepSentBotFile(accountId, chatId, msgId, 'voice', voiceAttachments, sentPath);
    }
    return { success: true, messageId: msgId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  } finally {
    // The converted copy is only for sending; the message's own copy is made before it goes
    void kept.then(() => removeConverted(note));
  }
}

/**
 * Send an animation/GIF
 */
export async function sendAnimation(accountId: string, chatId: string, animPath: string, caption?: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const fs = require('fs');
    const FormData = require('form-data');
    const form = new FormData();
    form.append('chat_id', chatId);
    appendBotUpload(form, 'animation', animPath);
    if (caption) form.append('caption', caption);
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendAnimation`, form, {
      headers: form.getHeaders(), timeout: 30000,
    });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    const msgId = String(res.data?.result?.message_id || '');
    if (msgId) {
      const animAttachments = res.data?.result?.animation ? [{
        type: 'gif', file_id: res.data.result.animation.file_id,
        file_unique_id: res.data.result.animation.file_unique_id,
        width: res.data.result.animation.width,
        height: res.data.result.animation.height,
        duration: res.data.result.animation.duration,
        file_size: res.data.result.animation.file_size,
        mime_type: res.data.result.animation.mime_type || '',
      }] : [];
      await saveSentBotFile(accountId, chatId, msgId, caption || '', 'gif', animAttachments, res.data?.result, animPath);
    }
    return { success: true, messageId: msgId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Send a video note (round video)
 */
export async function sendVideoNote(accountId: string, chatId: string, videoPath: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const fs = require('fs');
    const FormData = require('form-data');
    const form = new FormData();
    form.append('chat_id', chatId);
    appendBotUpload(form, 'video_note', videoPath);
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendVideoNote`, form, {
      headers: form.getHeaders(), timeout: 30000,
    });
    if (!res.data?.ok) return { success: false, error: res.data?.description || 'Telegram API error' };
    const msgId = String(res.data?.result?.message_id || '');
    if (msgId) {
      const vnAttachments = res.data?.result?.video_note ? [{
        type: 'video_note',
        file_id: res.data.result.video_note.file_id,
        file_unique_id: res.data.result.video_note.file_unique_id,
        length: res.data.result.video_note.length,
        duration: res.data.result.video_note.duration,
        file_size: res.data.result.video_note.file_size,
      }] : [];
      await saveSentBotFile(accountId, chatId, msgId, '', 'video_note', vnAttachments, res.data?.result, videoPath);
    }
    return { success: true, messageId: msgId };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Send a contact
 */
export async function sendContact(accountId: string, chatId: string, phone: string, firstName: string, lastName?: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const payload: Record<string, any> = { chat_id: chatId, phone_number: phone, first_name: firstName };
    if (lastName) payload.last_name = lastName;
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendContact`, payload, { timeout: REQUEST_TIMEOUT });
    return { success: true, messageId: String(res.data?.result?.message_id || '') };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Send a location
 */
export async function sendLocation(accountId: string, chatId: string, latitude: number, longitude: number): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendLocation`, {
      chat_id: chatId, latitude, longitude,
    }, { timeout: REQUEST_TIMEOUT });
    return { success: true, messageId: String(res.data?.result?.message_id || '') };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Show the typing indicator
 */
export async function sendChatAction(accountId: string, chatId: string, action: string, messageThreadId?: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const payload: Record<string, any> = { chat_id: chatId, action: action || 'typing' };
    // Inside a forum topic the status shows in that topic only
    const messageThread = botThreadId(messageThreadId);
    if (messageThread) payload.message_thread_id = messageThread;
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/sendChatAction`, payload, { timeout: 5000 });
    return { success: !!res.data?.ok, error: res.data?.ok ? undefined : res.data?.description || 'Telegram API error' };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/** Acknowledge an inline keyboard callback, optionally with a toast or alert. */
export async function answerCallbackQuery(accountId: string, callbackQueryId: string, text?: string, showAlert = false): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const payload: Record<string, any> = { callback_query_id: callbackQueryId };
    if (text) payload.text = text;
    if (showAlert) payload.show_alert = true;
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/answerCallbackQuery`, payload, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok, error: res.data?.ok ? undefined : res.data?.description };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Unpin a message
 */
export async function unpinChatMessage(accountId: string, chatId: string, messageId?: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const payload: Record<string, any> = { chat_id: chatId };
    if (messageId) payload.message_id = messageId;
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/unpinChatMessage`, payload, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Get the group member count
 */
export async function getChatMemberCount(accountId: string, chatId: string): Promise<ActionResult & { count?: number }> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const res = await axios.get(`${TELEGRAM_API}/bot${bot.botToken}/getChatMemberCount`, {
      params: { chat_id: chatId }, timeout: REQUEST_TIMEOUT,
    });
    if (res.data?.ok) return { success: true, count: res.data.result };
    return { success: false, error: res.data?.description || 'Failed' };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Restrict a member (mute / restrict). A permission left out counts as "not allowed".
 */
export async function restrictChatMember(accountId: string, chatId: string, userId: string, permissions: {
  canSendMessages?: boolean; canSendAudios?: boolean; canSendDocuments?: boolean;
  canSendPhotos?: boolean; canSendVideos?: boolean; canSendVideoNotes?: boolean;
  canSendVoiceNotes?: boolean; canSendPolls?: boolean; canSendOtherMessages?: boolean;
  canAddWebPagePreviews?: boolean; canChangeInfo?: boolean; canInviteUsers?: boolean;
  canPinMessages?: boolean;
}, untilDate?: number): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    const payload: Record<string, any> = {
      chat_id: chatId, user_id: userId,
      permissions: botApiFlags(permissions),
    };
    if (untilDate) payload.until_date = untilDate;
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/restrictChatMember`, payload, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Edit the caption of a media message
 */
export async function editMessageCaption(accountId: string, chatId: string, messageId: string, caption: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();
  try {
    await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/editMessageCaption`, {
      chat_id: chatId, message_id: messageId, caption,
    }, { timeout: REQUEST_TIMEOUT });
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

type ActionResult = { success: boolean; messageId?: string; error?: string };

/**
 * Start bot: registers inbox consumer with ingress and starts polling.
 */
/** Inbox consumer of the bot: saves messages, downloads media, emits events for the UI / workflows. */
function createInboxConsumer(): BotUpdateConsumer {
  return async (acc, update) => {
    Logger.log(`[TelegramBot] Received update: kind=${update.kind} accountId=${acc.accountId}`);
    // Handle both regular messages and channel posts
    if ((update.kind === 'message' || update.kind === 'channel_post') && update.message) {
      Logger.log(`[TelegramBot] Processing message from ${update.message.fromName}: ${(update.message.text || '').slice(0, 50)}`);
      const raw = update.message.raw;
      const notice = botServiceNotice(raw);
      if (notice) {
        // An option added to or taken off a poll: the card follows
        const poll = (raw.poll_option_added || raw.poll_option_deleted)?.poll_message?.poll;
        if (poll) void updateBotPoll(acc.accountId, poll);
        receiveBotNotice(acc, raw, notice);
        return;
      }
      await handleInboundMessage(acc, raw);
    }
    if ((update.kind === 'edited_message' || update.kind === 'edited_channel_post') && update.editedMessage) {
      const message = update.editedMessage;
      if (message.raw?.poll) void updateBotPoll(acc.accountId, message.raw.poll);
      EventBroadcaster.emit('event:telegramBotEditedMessage', {
        zaloId: acc.accountId,
        accountId: acc.accountId,
        channel: 'telegram_bot',
        chatId: message.chatId,
        threadId: message.chatId,
        fromId: message.fromId,
        fromName: message.fromName,
        messageId: message.messageId,
        content: message.text,
        chatType: message.chatType,
        timestamp: message.date || Date.now(),
        message: {
          channel: 'telegram_bot',
          threadId: message.chatId,
          data: {
            uidFrom: message.fromId,
            idTo: message.chatId,
            msgId: message.messageId,
            content: message.text,
            msgType: 'text',
            chatType: message.chatType,
          },
        },
        rawUpdate: update.raw,
      });
    }
    if (update.kind === 'poll' && update.poll) {
      void updateBotPoll(acc.accountId, update.poll);
    }
    if (update.kind === 'chat_join_request' && update.chatJoinRequest) {
      const request = update.chatJoinRequest;
      const chat = request.chat || {};
      const from = request.from || {};
      EventBroadcaster.emit('event:telegramBotJoinRequest', {
        zaloId: acc.accountId,
        accountId: acc.accountId,
        channel: 'telegram_bot',
        chatId: String(chat.id || ''),
        threadId: String(chat.id || ''),
        chatTitle: chat.title || '',
        chatType: chat.type || '',
        fromId: String(from.id || ''),
        fromName: [from.first_name, from.last_name].filter(Boolean).join(' ') || String(from.username || from.id || ''),
        bio: request.bio || '',
        timestamp: Number(request.date || Math.floor(Date.now() / 1000)) * 1000,
        rawUpdate: update.raw,
      });
    }
    if (update.kind === 'callback_query' && update.callbackQuery) {
      const query = update.callbackQuery;
      const chatId = String(query.message?.chat?.id || '');
      const from = query.from || {};
      const callbackData = String(query.data || '');

      // Acknowledge immediately so Telegram does not leave the button spinning
      // while a workflow is being queued/executed.
      void axios.post(`${TELEGRAM_API}/bot${acc.botToken}/answerCallbackQuery`, {
        callback_query_id: query.id,
      }, { timeout: REQUEST_TIMEOUT }).catch((err: any) => {
        Logger.warn(`[TelegramBot] answerCallbackQuery failed: ${err.message}`);
      });

      EventBroadcaster.emit('event:telegramBotCallback', {
        zaloId: acc.accountId,
        accountId: acc.accountId,
        channel: 'telegram_bot',
        chatId,
        threadId: chatId,
        fromId: String(from.id || ''),
        fromName: [from.first_name, from.last_name].filter(Boolean).join(' ') || String(from.username || from.id || ''),
        callbackQueryId: String(query.id || ''),
        callbackData,
        messageId: String(query.message?.message_id || ''),
        rawUpdate: update.raw,
      });
    }
    if (update.kind === 'my_chat_member' && update.chatMember) {
      const member = update.chatMember;
      const chat = member.chat || {};
      const previousStatus = String(member.old_chat_member?.status || '');
      const currentStatus = String(member.new_chat_member?.status || '');
      const wasInChat = !['left', 'kicked'].includes(previousStatus);
      const isInChat = !['left', 'kicked'].includes(currentStatus);
      const eventType = !wasInChat && isInChat ? 'added'
        : wasInChat && !isInChat ? 'removed'
        : 'permissions_changed';
      const actor = member.from || {};
      EventBroadcaster.emit('event:telegramBotMembership', {
        zaloId: acc.accountId,
        accountId: acc.accountId,
        channel: 'telegram_bot',
        chatId: String(chat.id || ''),
        threadId: String(chat.id || ''),
        chatTitle: chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || '',
        chatType: chat.type || '',
        eventType,
        previousStatus,
        currentStatus,
        actorId: String(actor.id || ''),
        actorName: [actor.first_name, actor.last_name].filter(Boolean).join(' ') || String(actor.username || actor.id || ''),
        timestamp: Number(member.date || Math.floor(Date.now() / 1000)) * 1000,
        rawUpdate: update.raw,
      });
    }
    // Another member joined / left / was removed (chat_member: Telegram sends it only while the bot is an admin of the group)
    if (update.kind === 'chat_member' && update.chatMember) {
      const member = update.chatMember;
      const chat = member.chat || {};
      const user = member.new_chat_member?.user || member.old_chat_member?.user || {};
      const previousStatus = String(member.old_chat_member?.status || '');
      const currentStatus = String(member.new_chat_member?.status || '');
      const wasInChat = !['left', 'kicked'].includes(previousStatus);
      const isInChat = !['left', 'kicked'].includes(currentStatus);
      const eventType = !wasInChat && isInChat ? 'joined'
        : wasInChat && !isInChat ? (currentStatus === 'kicked' ? 'removed' : 'left')
        : 'changed';
      const actor = member.from || {};
      if (eventType === 'joined') rememberBotGroupMember(acc.accountId, String(chat.id || ''), user);
      else if (eventType !== 'changed') markBotGroupMemberLeft(acc.accountId, String(chat.id || ''), String(user.id || ''));
      EventBroadcaster.emit('event:telegramBotMemberUpdate', {
        zaloId: acc.accountId,
        accountId: acc.accountId,
        channel: 'telegram_bot',
        chatId: String(chat.id || ''),
        threadId: String(chat.id || ''),
        chatTitle: chat.title || '',
        chatType: chat.type || '',
        eventType,
        previousStatus,
        currentStatus,
        memberId: String(user.id || ''),
        memberName: [user.first_name, user.last_name].filter(Boolean).join(' ') || String(user.username || user.id || ''),
        memberUsername: user.username || '',
        isBot: !!user.is_bot,
        actorId: String(actor.id || ''),
        actorName: [actor.first_name, actor.last_name].filter(Boolean).join(' ') || String(actor.username || actor.id || ''),
        timestamp: Number(member.date || Math.floor(Date.now() / 1000)) * 1000,
        rawUpdate: update.raw,
      });
    }
  };
}

/**
 * Attach the bot to the ingress (one getUpdates loop per token) and register the inbox consumer, even while the token's poller is
 * paused, so the inbox is not lost when receiving resumes. false = the token is being received by somewhere else (409).
 */
function attachIngress(account: BotAccount): boolean {
  const polling = BotIngress.startBot(account);
  const consumer = (account as any)._inboxConsumer as BotUpdateConsumer | undefined;
  if (consumer) BotIngress.registerConsumer(account.accountId, consumer);
  return polling;
}

function emitBotConnected(account: BotAccount): void {
  try {
    const { EventBroadcaster } = require('../../event/EventBroadcaster');
    EventBroadcaster.emit('event:connected', {
      zaloId: account.accountId,
      accountInfo: {
        full_name: account.botFirstName || account.botUsername || 'Telegram Bot',
        channel: 'telegram_bot',
      },
    });
  } catch {}
}

/** Remove the bot from the ingress + the registration list (does not notify the UI). */
function detachBot(accountId: string): void {
  const account = registeredAccounts.get(accountId);
  if (account) {
    const consumer = (account as any)._inboxConsumer;
    if (consumer) BotIngress.unregisterConsumer(accountId, consumer);
  }
  registeredAccounts.delete(accountId);
  BotIngress.stopBot(accountId);
  forgetBotPolls(accountId);
}

export function startBot(account: TelegramBotAccount): void {
  const registered = registeredAccounts.get(account.accountId);
  if (registered && registered.botToken === account.botToken) {
    // Already registered, same token = the user clicked reconnect. The bot's poller is paused (someone else receives the bot's messages, or the token is wrong) →
    // run again at once, keeping the consumer. Previously this returned straight away: the UI reported connected but the bot received no messages
    // until the app is reopened.
    if (BotIngress.isPollerRunning(account.accountId)) return;
    const resumed = BotIngress.resumeBot(account.accountId) || attachIngress(registered);
    if (resumed) {
      emitBotConnected(registered);
      Logger.log(`[TelegramBotChannel] Resumed polling for ${account.accountId} (@${registered.botUsername})`);
    }
    return;
  }
  // Token has the wrong format, usually an encrypted copy that cannot be decrypted on this machine: do not register it; the health check will try
  // reconnecting every minute forever
  if (!isTelegramBotToken(account.botToken)) {
    throw new Error(tr('Token bot không hợp lệ hoặc không giải mã được trên máy này. Vui lòng kết nối lại bot bằng token.'));
  }
  // Reconnect with a new token: remove the registration of the old token
  if (registered) detachBot(account.accountId);
  registeredAccounts.set(account.accountId, account);
  void DatabaseService.getInstance()?.repairTelegramLastMessagePreviews(account.accountId, 'telegram_bot');

  // Store consumer reference for cleanup
  (account as any)._inboxConsumer = createInboxConsumer();
  if (!attachIngress(account)) {
    Logger.warn(`[TelegramBotChannel] Bot ${account.accountId} is configured but polling is paused because this token is in use elsewhere.`);
    return;
  }

  // Emit connected event so UI knows bot is online
  emitBotConnected(account);

  Logger.log(`[TelegramBotChannel] Registered inbox consumer for ${account.accountId} (@${account.botUsername})`);
}

/**
 * Stop bot: unregisters consumer and stops ingress.
 */
export function stopBot(accountId: string): void {
  detachBot(accountId);

  // Emit disconnected event so UI knows bot is offline
  try {
    const { EventBroadcaster } = require('../../event/EventBroadcaster');
    EventBroadcaster.emit('event:disconnected', {
      zaloId: accountId,
      reason: 'manual_disconnect',
    });
  } catch {}

  Logger.log(`[TelegramBotChannel] Stopped for ${accountId}`);
}

/**
 * Stop all bots
 */
export function stopAllBots(): void {
  for (const [id] of registeredAccounts) {
    stopBot(id);
  }
}

/**
 * Get active bot status
 */
export function getActiveBots(): TelegramBotAccount[] {
  return Array.from(registeredAccounts.values());
}

/**
 * Check if a bot is actively polling (not just registered).
 * Returns true if the bot's ingress poller is running.
 */
export function isBotPolling(accountId: string): boolean {
  return registeredAccounts.has(accountId) && BotIngress.isPollerRunning(accountId);
}

/** Prevent the periodic health check from fighting an external getUpdates consumer. */
export function isBotPollingConflict(accountId: string): boolean {
  return registeredAccounts.has(accountId) && BotIngress.hasPollingConflict(accountId);
}

/** The bot's receiving state for the UI: polling / conflict (received elsewhere) / unauthorized / not_found / stopped. */
export function getBotPollState(accountId: string): BotIngress.BotPollState {
  return registeredAccounts.has(accountId) ? BotIngress.getPollState(accountId) : 'stopped';
}

/**
 * Attempt to reconnect a bot if it's registered but not polling.
 * Returns true if reconnection was attempted.
 */
export function tryReconnectBot(accountId: string): boolean {
  const account = registeredAccounts.get(accountId);
  if (!account) return false;

  // Check if already polling
  if (BotIngress.isPollerRunning(accountId)) return false;
  if (BotIngress.hasPollingConflict(accountId)) return false;

  // Re-register with the ingress (with the inbox consumer; before, a new poller had no consumer, so messages were dropped)
  try {
    if (!attachIngress(account)) return false;
    Logger.log(`[TelegramBotChannel] Reconnected bot ${accountId}`);
    return true;
  } catch (err: any) {
    Logger.warn(`[TelegramBotChannel] Failed to reconnect bot ${accountId}: ${err.message}`);
    return false;
  }
}

/**
 * Validate a bot token with getMe
 */
export async function validateBotToken(botToken: string): Promise<{ success: boolean; bot?: any; error?: string }> {
  return BotIngress.validateBotToken(botToken);
}

// ─── Group Management API ────────────────────────────────────────────────────
// For workflows. The group screens and the public API use telegramBotGroups.ts, which reads and changes everything else.

/**
 * Kick / ban a member from the group
 */
export async function banChatMember(accountId: string, chatId: string, userId: string, untilDate?: number): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();

  try {
    const payload: Record<string, any> = { chat_id: chatId, user_id: userId };
    if (untilDate) payload.until_date = untilDate;
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/banChatMember`, payload, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Unban a member
 */
export async function unbanChatMember(accountId: string, chatId: string, userId: string, onlyIfBanned?: boolean): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();

  try {
    const payload: Record<string, any> = { chat_id: chatId, user_id: userId };
    if (onlyIfBanned !== undefined) payload.only_if_banned = onlyIfBanned;
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/unbanChatMember`, payload, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Approve or decline a request to join a group (chat_join_request). The bot must be an admin with the "invite users" right.
 */
export async function answerChatJoinRequest(accountId: string, chatId: string, userId: string, approve: boolean): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();

  try {
    const method = approve ? 'approveChatJoinRequest' : 'declineChatJoinRequest';
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/${method}`, { chat_id: chatId, user_id: userId }, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Leave the group
 */
export async function leaveChat(accountId: string, chatId: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();

  try {
    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/leaveChat`, { chat_id: chatId }, { timeout: REQUEST_TIMEOUT });
    return { success: !!res.data?.ok };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}

/**
 * Change the group's photo
 */
export async function setChatPhoto(accountId: string, chatId: string, photoPath: string): Promise<ActionResult> {
  const bot = registeredAccounts.get(accountId);
  if (!bot) return botOffline();

  try {
    const fs = require('fs');
    const FormData = require('form-data');
    const form = new FormData();
    form.append('chat_id', chatId);
    appendBotUpload(form, 'photo', photoPath);

    const res = await axios.post(`${TELEGRAM_API}/bot${bot.botToken}/setChatPhoto`, form, {
      headers: form.getHeaders(),
      timeout: 30000,
    });
    return { success: !!res.data?.ok };
  } catch (err: any) {
    return { success: false, error: err.response?.data?.description || err.message };
  }
}
