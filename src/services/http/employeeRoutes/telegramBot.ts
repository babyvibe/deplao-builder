/**
 * Employee-mode routes of the Telegram bot handlers (electron/ipc/telegram/telegramIpc.ts): sending, messages, the bot itself.
 * Groups and channels of a bot: ./telegramBotGroups.ts. The bot runs on Boss only, so an employee machine never sends anything itself.
 *
 * Boss gives one request to Telegram 30 s: sends wait longer than that here, so the employee sees Telegram's own answer.
 */

import { BOSS_ONLY, CHAT, PROXY_MEDIUM_TIMEOUT_MS, PROXY_SLOW_TIMEOUT_MS, proxy, type EmployeeChannelSpec } from './shared';

export const TELEGRAM_BOT_CHANNEL_ROUTES: Readonly<Record<string, EmployeeChannelSpec>> = Object.freeze({
  // ── The bot itself (token, polling, command menu): Boss only ────────────
  'telegram:validateBot': BOSS_ONLY,
  'telegram:startBot': BOSS_ONLY,
  'telegram:stopBot': BOSS_ONLY,
  'telegram:getActiveBots': BOSS_ONLY, // status: snapshot + relayed event:connected / event:disconnected
  'telegram:isBotPolling': BOSS_ONLY,
  'telegram:getBotMenu': BOSS_ONLY, // read and written on the settings page of the account, which only Boss has
  'telegram:saveBotMenu': BOSS_ONLY,
  // ── Sending messages ─────────────────────────────────────────────────────
  'telegram:sendMessage': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegram:sendPoll': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegram:sendContact': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegram:sendLocation': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegram:forwardMessage': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }), // `messageIds` of the answer: all recorded as sent by the employee
  // Files: the path fields are uploaded to Boss first (PROXY_FILE_PATH_FIELDS, `photoPaths` of an album: PROXY_FILE_PATH_LIST_FIELDS)
  'telegram:sendPhoto': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegram:sendPhotoAlbum': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // the album's first message is recorded, like telegramUser:sendAlbum
  'telegram:sendVideo': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegram:sendDocument': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegram:sendAudio': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegram:sendSticker': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegram:sendVoice': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegram:sendAnimation': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegram:sendVideoNote': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  // ── Messages ────────────────────────────────────────────────────────────
  'telegram:editMessage': proxy(),
  'telegram:editMessageCaption': proxy(),
  'telegram:deleteMessage': proxy(),
  'telegram:addReaction': proxy(),
  'telegram:pinMessage': proxy(),
  'telegram:unpinChatMessage': proxy(),
  'telegram:sendChatAction': proxy(), // "đang nhập…": nothing is sent to the conversation
  'telegram:downloadMessageMedia': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // Boss downloads, the file is then read through /api/media
  // ── Groups (the rest is in telegramBotGroups.ts) ─────────────────────────
  'telegram:getChatMemberCount': proxy(),
  'telegram:restrictChatMember': proxy(), // same right as telegram:restrictMember
});
