/**
 * Command menu and profile of a Telegram bot account: read from Telegram, written back when the user updates it.
 * Telegram is the source of truth (BotFather and other programs edit the same lists), so every open of the editor reads
 * again and a save first checks that nobody changed the menu since. The last read is kept in app_settings
 * (`tgbot_menu_<account>`): the UI has something to show at once and offline.
 *
 * syncBotOnStart runs when a bot starts (app start, a bot just added, reconnected): name, @username, picture and menu.
 * The bot token never reaches a log line or an error text.
 */
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import Logger from '../../../utils/Logger';
import { whenStartupSettled } from '../../../utils/startup/startupSettle';
import DatabaseService from '../../database/DatabaseService';
import EventBroadcaster from '../../event/EventBroadcaster';
import FileStorageService from '../../file/FileStorageService';
import { writeMediaFile } from '../../file/writeMediaFile';
import { isTelegramBotToken } from '../../../shared/accounts/storedCredential';
import { encodedLocalMediaUrl } from '../../../shared/media/localMediaUrl';
import {
  BOT_COMMAND_TITLE_MAX, BOT_MENU_MAX, BOT_MENU_READS, buttonFromApi, commandsFromApi, menuSignature, nextButtonWrite,
  overridingLists, parseSnapshot, privateList, recentButtonWrite, sameButton, sameCommands, sameListKey, settledButton,
  type BotMenuButton, type BotMenuCommand, type BotMenuList, type BotMenuListKey, type BotMenuSnapshot,
} from '../../../shared/telegram/botMenu';
import { tr } from '../../../shared/i18n';
import { getActiveBots } from './TelegramBotChannelService';

const TELEGRAM_API = 'https://api.telegram.org';
const REQUEST_TIMEOUT_MS = 15_000;
/** Calls in flight at once while reading the lists. */
const READ_PARALLEL = 4;
/** Telegram asks to wait at most this long → wait and try once more, otherwise tell the user. */
const MAX_WAIT_S = 5;

export const botMenuSettingKey = (accountId: string): string => `tgbot_menu_${accountId}`;

// ─── Bot API calls ────────────────────────────────────────────────────────

class BotApiError extends Error {}

/** What went wrong in words the user can act on. */
function explainBotApiError(err: any): string {
  if (err instanceof BotApiError) return err.message;
  const status = Number(err?.response?.status) || 0;
  const description = String(err?.response?.data?.description || '');
  if (status === 401 || status === 404) return tr('Token của bot không còn dùng được. Kết nối lại bot bằng token mới.');
  if (status === 429) {
    return tr('Telegram đang giới hạn, thử lại sau {{seconds}} giây', { seconds: Number(err.response.data?.parameters?.retry_after) || 30 });
  }
  if (/DESCRIPTION/i.test(description)) return tr('Telegram không nhận tên của một mục trong menu. Kiểm tra lại các tên.');
  if (/COMMAND/i.test(description)) return tr('Telegram không nhận một lệnh trong menu. Kiểm tra lại các lệnh.');
  if (/URL/i.test(description)) return tr('Telegram không mở được link của nút Menu. Kiểm tra lại link.');
  if (!err?.response) return tr('Không kết nối được tới Telegram. Kiểm tra mạng rồi thử lại.');
  return description || tr('Telegram báo lỗi {{status}}', { status });
}

async function callBotApi<T>(token: string, method: string, payload: Record<string, unknown> = {}): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await axios.post(`${TELEGRAM_API}/bot${token}/${method}`, payload, { timeout: REQUEST_TIMEOUT_MS });
      if (!res.data?.ok) throw new BotApiError(res.data?.description || tr('Telegram không trả lời'));
      return res.data.result as T;
    } catch (err: any) {
      const wait = Number(err?.response?.data?.parameters?.retry_after) || 0;
      if (attempt > 0 || wait <= 0 || wait > MAX_WAIT_S) throw err;
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
  }
}

/** Token of a bot account of this machine: the running bot, else the saved account. */
function botToken(accountId: string): string {
  const running = getActiveBots().find((bot) => bot.accountId === accountId)?.botToken;
  const token = running
    || DatabaseService.getInstance().getAccounts().find((acc) => acc.zalo_id === accountId && (acc as any).channel === 'telegram_bot')?.cookies
    || '';
  if (!isTelegramBotToken(token)) throw new BotApiError(tr('Bot chưa kết nối. Kết nối lại bot rồi thử lại.'));
  return token.trim();
}

// ─── Reading ──────────────────────────────────────────────────────────────

/** The last read kept on this machine, or null. */
export function cachedBotMenu(accountId: string): BotMenuSnapshot | null {
  return parseSnapshot(DatabaseService.getInstance().getSetting(botMenuSettingKey(accountId)));
}

function storeSnapshot(accountId: string, snapshot: BotMenuSnapshot): BotMenuSnapshot {
  DatabaseService.getInstance().setSetting(botMenuSettingKey(accountId), JSON.stringify(snapshot));
  return snapshot;
}

async function fetchMenu(token: string): Promise<Pick<BotMenuSnapshot, 'lists' | 'button'>> {
  const lists: BotMenuList[] = [];
  const buttonRead = callBotApi<unknown>(token, 'getChatMenuButton');
  // Handled by the await below; keeps a failure of the lists from leaving this one unhandled
  buttonRead.catch(() => {});
  for (let i = 0; i < BOT_MENU_READS.length; i += READ_PARALLEL) {
    const answers = await Promise.all(BOT_MENU_READS.slice(i, i + READ_PARALLEL).map(async (key) => ({
      ...key,
      commands: commandsFromApi(await callBotApi(token, 'getMyCommands', {
        scope: { type: key.scope }, ...(key.language ? { language_code: key.language } : {}),
      })),
    })));
    lists.push(...answers.filter((list) => list.commands.length > 0));
  }
  return { lists, button: buttonFromApi(await buttonRead) };
}

const reads = new Map<string, Promise<BotMenuSnapshot>>();

/** Reads the menu from Telegram and keeps it. Two readers at the same time share one read. */
export function readBotMenu(accountId: string): Promise<BotMenuSnapshot> {
  const running = reads.get(accountId);
  if (running) return running;
  const read = (async () => {
    const menu = await fetchMenu(botToken(accountId));
    const kept = cachedBotMenu(accountId);
    const now = Date.now();
    return storeSnapshot(accountId, {
      lists: menu.lists,
      button: settledButton(menu.button, kept?.buttonWrite, now),
      readAt: now,
      lastSaved: kept?.lastSaved,
      buttonWrite: recentButtonWrite(kept?.buttonWrite, now),
    });
  })().finally(() => { reads.delete(accountId); });
  reads.set(accountId, read);
  return read;
}

export type BotMenuReadResult = { success: boolean; snapshot: BotMenuSnapshot | null; error?: string };

/** For the UI: a fresh read; when Telegram cannot be read, the kept one comes with the reason. */
export async function getBotMenu(params: { accountId: string; cached?: boolean }): Promise<BotMenuReadResult> {
  const accountId = String(params?.accountId || '');
  if (params?.cached) return { success: true, snapshot: cachedBotMenu(accountId) };
  try {
    return { success: true, snapshot: await readBotMenu(accountId) };
  } catch (err: any) {
    const error = explainBotApiError(err);
    Logger.warn(`[BotMenu] ${accountId}: read failed: ${error}`);
    return { success: false, snapshot: cachedBotMenu(accountId), error };
  }
}

// ─── Writing ──────────────────────────────────────────────────────────────

export interface SaveBotMenuParams {
  accountId: string;
  /** menuSignature of the snapshot the edit started from. */
  base: string;
  /** Write even though the menu changed on Telegram since then. */
  force?: boolean;
  commands: BotMenuCommand[];
  button: BotMenuButton;
  /** Lists of one language to delete, so that every customer sees this menu. */
  clear?: BotMenuListKey[];
}

export type SaveBotMenuResult = {
  success: boolean;
  /** Not written: the menu on Telegram is no longer the one the edit started from (`snapshot` = what it is now). */
  conflict?: boolean;
  error?: string;
  snapshot?: BotMenuSnapshot | null;
};

function checkCommands(commands: BotMenuCommand[]): BotMenuCommand[] {
  if (commands.length > BOT_MENU_MAX) throw new BotApiError(tr('Menu tối đa {{max}} mục', { max: BOT_MENU_MAX }));
  const seen = new Set<string>();
  return commands.map((item) => {
    const command = String(item?.command ?? '').trim();
    const description = String(item?.description ?? '').trim();
    if (!/^[a-z0-9_]{1,32}$/.test(command) || seen.has(command)) {
      throw new BotApiError(tr('Lệnh /{{command}} không dùng được trong menu', { command }));
    }
    if (!description || description.length > BOT_COMMAND_TITLE_MAX) {
      throw new BotApiError(tr('Tên của lệnh /{{command}} trống hoặc quá dài', { command }));
    }
    seen.add(command);
    return item.is_ephemeral ? { command, description, is_ephemeral: true } : { command, description };
  });
}

const listPayload = (key: BotMenuListKey) => ({
  scope: { type: key.scope }, ...(key.language ? { language_code: key.language } : {}),
});

/**
 * Writes the menu customers see in private chats: into the list they see now (all_private_chats when a program set one,
 * else the general list, where BotFather writes too). A language list with the same content goes away with it: it would
 * keep showing the old menu. The answer is what Telegram holds afterwards.
 */
export async function saveBotMenu(params: SaveBotMenuParams): Promise<SaveBotMenuResult> {
  const accountId = String(params?.accountId || '');
  let listsWritten = false;
  try {
    const commands = checkCommands(Array.isArray(params.commands) ? params.commands : []);
    const { button } = params;
    const token = botToken(accountId);
    // A read that started before this save may end after it: wait, then read again
    await reads.get(accountId)?.catch(() => {});
    const before = await readBotMenu(accountId);
    if (!params.force && menuSignature(before) !== params.base) return { success: false, conflict: true, snapshot: before };

    const main = privateList(before.lists);
    const target: BotMenuListKey = { scope: main?.scope ?? 'default', language: '' };
    const changed = !sameCommands(main?.commands ?? [], commands);
    if (changed) {
      if (commands.length) await callBotApi(token, 'setMyCommands', { commands, ...listPayload(target) });
      else await callBotApi(token, 'deleteMyCommands', listPayload(target));
      listsWritten = true;
    }
    const copies = changed && main ? overridingLists(before.lists).filter((list) => sameCommands(list.commands, main.commands)) : [];
    const clear = before.lists.filter((list) => list.language
      && [...(params.clear ?? []), ...copies].some((key) => sameListKey(key, list)));
    for (const key of clear) {
      await callBotApi(token, 'deleteMyCommands', listPayload(key));
      listsWritten = true;
    }
    let { buttonWrite } = before;
    if (!sameButton(before.button, button)) {
      await callBotApi(token, 'setChatMenuButton', {
        menu_button: button.type === 'web_app' ? { type: 'web_app', text: button.text, web_app: { url: button.url } } : { type: 'commands' },
      });
      buttonWrite = nextButtonWrite(before.button, button, buttonWrite, Date.now());
    }
    // Everything is written: a failed re-read must not look like a failed save, so keep what was sent until the next read
    storeSnapshot(accountId, {
      lists: [
        ...(commands.length ? [{ ...target, commands }] : []),
        ...before.lists.filter((list) => !sameListKey(list, target) && !clear.some((key) => sameListKey(key, list))),
      ],
      button,
      readAt: Date.now(),
      lastSaved: { commands, button, at: Date.now() },
      buttonWrite,
    });
    return { success: true, snapshot: (await getBotMenu({ accountId })).snapshot };
  } catch (err: any) {
    const reason = explainBotApiError(err);
    Logger.warn(`[BotMenu] ${accountId}: save failed: ${reason}`);
    if (!listsWritten) return { success: false, error: reason };
    // Part of it is on Telegram already: say so and show what is there now
    const after = await getBotMenu({ accountId });
    return { success: false, error: tr('Mới cập nhật được một phần: {{reason}}', { reason }), snapshot: after.snapshot };
  }
}

// ─── Name, picture ────────────────────────────────────────────────────────

/** `?v=` of a stored picture: Telegram's id of the photo, so an unchanged one is not downloaded again. */
const storedPhotoId = (url: string): string => {
  const id = url.startsWith('local-media:') ? /[?&]v=([^&]+)/.exec(url)?.[1] : '';
  return id ? decodeURIComponent(id) : '';
};

async function downloadBotPhoto(token: string, accountId: string, stored: string): Promise<string | null> {
  const result = await callBotApi<any>(token, 'getUserProfilePhotos', { user_id: Number(accountId), limit: 1 });
  const sizes: any[] = Array.isArray(result?.photos?.[0]) ? result.photos[0] : [];
  const photo = sizes.find((size) => Number(size?.width) >= 320) ?? sizes[sizes.length - 1];
  if (!photo?.file_id || !photo.file_unique_id) return null;
  if (storedPhotoId(stored) === photo.file_unique_id) return null;
  const file = await callBotApi<any>(token, 'getFile', { file_id: photo.file_id });
  if (!file?.file_path) return null;
  const answer = await axios.get(`${TELEGRAM_API}/file/bot${token}/${file.file_path}`, { responseType: 'arraybuffer', timeout: REQUEST_TIMEOUT_MS });
  const bytes = Buffer.from(answer.data);
  if (!bytes.length) return null;
  const folder = path.join(FileStorageService.getBaseDir(), '_avatars', 'telegram');
  await fs.promises.mkdir(folder, { recursive: true });
  const filePath = path.join(folder, `telegram_bot_self_${accountId}.jpg`);
  await writeMediaFile(filePath, bytes);
  return `${encodedLocalMediaUrl(filePath)}?v=${encodeURIComponent(photo.file_unique_id)}`;
}

/** Name, @username and picture as set in BotFather → the account. Only what changed is written and sent to the UI. */
export async function syncBotProfile(accountId: string): Promise<void> {
  const token = botToken(accountId);
  const me = await callBotApi<any>(token, 'getMe');
  if (String(me?.id ?? '') !== accountId) return;
  const db = DatabaseService.getInstance();
  const account = db.queryOne<{ full_name: string | null; username: string | null; avatar_url: string | null }>(
    `SELECT full_name, username, avatar_url FROM accounts WHERE zalo_id = ? AND channel = 'telegram_bot'`, [accountId]);
  if (!account) return;
  const changes: { full_name?: string; username?: string; avatar_url?: string } = {};
  const name = String(me.first_name || '').trim();
  const username = String(me.username || '').trim();
  if (name && name !== account.full_name) changes.full_name = name;
  if (username && username !== account.username) changes.username = username;
  try {
    const picture = await downloadBotPhoto(token, accountId, account.avatar_url || '');
    if (picture) changes.avatar_url = picture;
  } catch (err: any) {
    Logger.warn(`[BotMenu] ${accountId}: picture not loaded: ${explainBotApiError(err)}`);
  }
  const columns = Object.keys(changes) as Array<keyof typeof changes>;
  if (!columns.length) return;
  db.run(`UPDATE accounts SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE zalo_id = ?`,
    [...columns.map((column) => changes[column]), accountId]);
  EventBroadcaster.broadcastAccountProfile(accountId, changes);
}

let startQueue: Promise<void> = Promise.resolve();

/** After a bot started: name, picture, menu. Waits until the app has settled, then one bot after another. */
export function syncBotOnStart(accountId: string): void {
  whenStartupSettled(() => {
    startQueue = startQueue.then(async () => {
      try {
        await syncBotProfile(accountId);
        const menu = await readBotMenu(accountId);
        Logger.log(`[BotMenu] ${accountId}: synced, ${privateList(menu.lists)?.commands.length ?? 0} command(s)`);
      } catch (err: any) {
        Logger.warn(`[BotMenu] ${accountId}: sync failed: ${explainBotApiError(err)}`);
      }
    });
  });
}
