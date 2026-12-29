/**
 * Channel runtimes of the main process: Zalo, Facebook, Telegram bot, Telegram user (+ the shared Go bridges), registered in the
 * registry of src/services/accounts/channelRuntime.ts by wrapping each channel's existing functions.
 *
 * A new channel = one runtime file + one line in registerDefaultChannelRuntimes() (and its IPC register in CHANNEL_IPC_REGISTRARS).
 */
import DatabaseService from '../../src/services/database/DatabaseService';
import LoginService from '../../src/services/login/LoginService';
import EventBroadcaster from '../../src/services/event/EventBroadcaster';
import ConnectionManager from '../../src/utils/connection/ConnectionManager';
import FacebookConnectionManager from '../../src/utils/connection/FacebookConnectionManager';
import * as TelegramUserListener from '../../src/services/telegram/TelegramUserListener';
import * as TelegramBotChannelService from '../../src/services/telegram/bot/TelegramBotChannelService';
import { syncBotOnStart } from '../../src/services/telegram/bot/telegramBotMenu';
import { isUndecryptedCredential } from '../../src/shared/accounts/storedCredential';
import { listChannelRuntimes, registerChannelRuntime, type ChannelRuntime } from '../../src/services/accounts/channelRuntime';
import {
  reconnectAllFBAccounts,
  reconnectFacebookAccount,
  registerFacebookIpc,
  signOutFacebookAccount,
  startFacebookWakeReconnect,
} from '../ipc/facebook/facebookIpc';
import { tr } from '../../src/shared/i18n';
import { whatsappRuntime } from '../../src/services/whatsapp/whatsappRuntime';
import { instagramRuntime } from '../../src/services/instagram/instagramRuntime';
import { facebookPageRuntime } from '../../src/services/facebookPage/facebookPageRuntime';

let loginServiceInstance: LoginService | null = null;
const loginService = (): LoginService => (loginServiceInstance ??= new LoginService());

// ─── Zalo ──────────────────────────────────────────────────────────────────

/** Reconnect a Zalo account using the saved session with the newly chosen proxy (null = connect directly). */
async function reconnectZaloAccount(zaloId: string, proxyId: number | null): Promise<void> {
  const db = DatabaseService.getInstance();
  const acc: any = db.getAccounts().find((a: any) => a.zalo_id === zaloId);
  if (!acc?.cookies || isUndecryptedCredential(acc.cookies)) {
    throw new Error(tr('Phiên đăng nhập không dùng được trên máy này, cần đăng nhập lại tài khoản'));
  }
  // Disconnect the old session (it still goes through the old proxy), then sign in again with the saved cookies via the new proxy
  await loginService().disconnectUser(zaloId);
  const ok = await loginService().connectUser({ imei: acc.imei, cookies: acc.cookies, userAgent: acc.user_agent, proxyId })
    .catch((err: any) => { throw new Error(err?.message || tr('Không kết nối lại được')); });
  if (!ok) {
    db.setListenerActive(zaloId, false);
    EventBroadcaster.broadcastListenerDead(zaloId, 'connect_failed');
    throw new Error(proxyId ? tr('Không đăng nhập được Zalo qua proxy này') : tr('Không kết nối lại được Zalo'));
  }
  db.setListenerActive(zaloId, true);
}

// Zalo accounts connect through startupAllWorkspaces (main.ts), so there is no reconnectAll here.
const zaloRuntime: ChannelRuntime = {
  name: 'zalo',
  channels: ['zalo'],
  isOnline: (id) => ConnectionManager.isConnected(id),
  isConnected: (id) => ConnectionManager.getConnection(id) !== undefined,
  disconnect: (id) => loginService().disconnectUser(id),
  remove: async (id) => {
    const ZaloLoginHelper = require('../../src/utils/zalo/ZaloLoginHelper').default;
    ZaloLoginHelper.markRemoved(id);
    if (ConnectionManager.getConnection(id)) {
      await loginService().disconnectUser(id);
    }
  },
  proxy: { apply: (id, proxyId) => reconnectZaloAccount(id, proxyId) },
};

// ─── Facebook ──────────────────────────────────────────────────────────────

/** accounts.zalo_id of a Facebook account = facebook_id; the connection manager is keyed by the fb_accounts UUID. */
function facebookConnected(facebookId: string): boolean {
  const fbAcc = DatabaseService.getInstance().getFBAccountByFacebookId(facebookId);
  return !!(fbAcc?.id && FacebookConnectionManager.get(fbAcc.id)?.isConnected());
}

const facebookRuntime: ChannelRuntime = {
  name: 'facebook',
  channels: ['facebook'],
  reconnectAll: () => reconnectAllFBAccounts(),
  // Facebook accounts reconnect right after the computer wakes up, not after their MQTT backoff
  startWatchdogs: () => startFacebookWakeReconnect(),
  isOnline: facebookConnected,
  // Same path as before the registry (LoginService.disconnectUser).
  disconnect: (id) => loginService().disconnectUser(id),
  remove: async (id) => {
    // Sign out (disconnect, delete the cookie + session in fb_accounts; a raw cookie still left behind would reconnect the removed
    // account by itself the next time the app opens). The FB table is handled by deleteAccountData when all data is deleted.
    const fbAcc = DatabaseService.getInstance().getFBAccountByFacebookId(id);
    if (fbAcc?.id) await signOutFacebookAccount(fbAcc.id);
  },
  proxy: { apply: (id) => reconnectFacebookAccount(id) },
};

// ─── Telegram ──────────────────────────────────────────────────────────────

/**
 * Auto-reconnect all Telegram accounts (bot + user, in DB order) when the app starts.
 * Registered on the Telegram user runtime; it covers bots too, as before the registry.
 */
async function reconnectAllTelegramAccounts(): Promise<void> {
  try {
    const db = DatabaseService.getInstance();
    if (!db) return;

    const accounts = db.getAccounts();
    const telegramAccounts = accounts.filter((a: any) => {
      const ch = a.channel || 'zalo';
      return (ch === 'telegram_bot' || ch === 'telegram_user') && a.is_active;
    });

    if (telegramAccounts.length === 0) return;

    console.log(`[main] Auto-reconnecting ${telegramAccounts.length} Telegram account(s)...`);

    for (const acc of telegramAccounts) {
      const channel = acc.channel || 'zalo';
      try {
        if (channel === 'telegram_bot') {
          TelegramBotChannelService.startBot({
            accountId: acc.zalo_id,
            botToken: acc.cookies || '',
            botUsername: (acc as any).username || '',
            botFirstName: acc.full_name || '',
          });
          syncBotOnStart(acc.zalo_id);
          console.log(`[main] Telegram Bot ${acc.zalo_id} polling started`);
        } else if (channel === 'telegram_user') {
          const stringSession = acc.cookies || '';
          if (!stringSession) {
            console.warn(`[main] Telegram User ${acc.zalo_id} has no session - skipping`);
            continue;
          }
          // Check that the session is valid (a GramJS session is base64 that decodes to JSON)
          // If the session starts with "U2Fsd" = an encrypted blob that could not be decrypted → skip
          if (stringSession.trimStart().startsWith('U2Fsd')) {
            console.warn(`[main] Telegram User ${acc.zalo_id} session is encrypted blob (decrypt failed) - needs re-login`);
            continue;
          }
          const result = await TelegramUserListener.startListener({
            accountId: acc.zalo_id,
            phoneNumber: acc.phone || '',
            stringSession,
          });
          if (result?.success) {
            console.log(`[main] Telegram User ${acc.zalo_id} listener started`);
          } else {
            console.warn(`[main] Telegram User ${acc.zalo_id} failed: ${result?.error}`);
          }
        }
      } catch (err: any) {
        console.warn(`[main] Failed to reconnect Telegram ${acc.zalo_id}: ${err.message}`);
      }
    }
  } catch (err: any) {
    console.error('[main] reconnectAllTelegramAccounts error:', err.message);
  }
}

/** Every 60 s: registered bots that stopped polling reconnect (unless another client polls the same bot). */
function startTelegramBotHealthCheck(): void {
  setInterval(() => {
    try {
      const { isBotPolling, isBotPollingConflict, tryReconnectBot, getActiveBots } = TelegramBotChannelService;
      for (const bot of getActiveBots()) {
        if (!isBotPolling(bot.accountId)) {
          if (isBotPollingConflict(bot.accountId)) continue;
          console.log(`[main] Telegram Bot ${bot.accountId} not polling — attempting reconnect`);
          tryReconnectBot(bot.accountId);
        }
      }
    } catch {}
  }, 60_000);
}

const telegramBotRuntime: ChannelRuntime = {
  name: 'telegram_bot',
  channels: ['telegram_bot'],
  startWatchdogs: startTelegramBotHealthCheck,
  onQuit: () => TelegramBotChannelService.stopAllBots(),
  isOnline: (id) => TelegramBotChannelService.isBotPolling(id),
  // Same path as before the registry (LoginService.disconnectUser); the bot keeps polling.
  disconnect: (id) => loginService().disconnectUser(id),
  // The Bot API is not in ConnectionManager: stop receiving messages for the bot before removing it.
  remove: async (id) => { TelegramBotChannelService.stopBot(id); },
};

const telegramUserRuntime: ChannelRuntime = {
  name: 'telegram_user',
  channels: ['telegram_user'],
  reconnectAll: reconnectAllTelegramAccounts,
  // MTProto connections cannot notice a sleep by themselves: GramJS finds the dead socket only at its next ping, then backs off.
  onResume: (reason) => TelegramUserListener.handleSystemResume(reason),
  onQuit: () => TelegramUserListener.stopAllListeners(),
  isOnline: (id) => TelegramUserListener.isConnected(id),
  disconnect: async (id) => { TelegramUserListener.stopListener(id); },
  // MTProto is independent from ConnectionManager: stop the live GramJS client before removing its local session.
  remove: async (id) => { TelegramUserListener.stopListener(id); },
};

// ─── Shared Go bridges (WhatsApp / Instagram) ──────────────────────────────

/** Lifecycle only. Loaded lazily so nothing bridge-related loads when no bridge account exists. */
const bridgesRuntime: ChannelRuntime = {
  name: 'bridges',
  channels: [],
  onResume: () => require('../../src/services/bridges').resumeAllBridges(),
  onQuit: () => require('../../src/services/bridges').stopAllBridges(),
};

// ─── Registration ──────────────────────────────────────────────────────────

/** Registers the built-in runtimes once (idempotent: main.ts and registerLoginIpc both call it). */
export function registerDefaultChannelRuntimes(): void {
  if (listChannelRuntimes().some((rt) => rt === zaloRuntime)) return;
  registerChannelRuntime(zaloRuntime);
  registerChannelRuntime(facebookRuntime);
  registerChannelRuntime(telegramBotRuntime);
  registerChannelRuntime(telegramUserRuntime);
  registerChannelRuntime(bridgesRuntime);
  registerChannelRuntime(whatsappRuntime);
  registerChannelRuntime(instagramRuntime);
  registerChannelRuntime(facebookPageRuntime);
}

/** IPC handlers of each channel, registered by main.ts in this order. A new channel adds its register call here. */
export const CHANNEL_IPC_REGISTRARS: ReadonlyArray<() => void> = [
  () => registerFacebookIpc(),
  () => (require('../ipc/telegram/telegramIpc') as typeof import('../ipc/telegram/telegramIpc')).registerTelegramIpc(),
  () => (require('../ipc/telegram/telegramBotGroupIpc') as typeof import('../ipc/telegram/telegramBotGroupIpc')).registerTelegramBotGroupIpc(),
  () => (require('../ipc/telegram/telegramUserIpc') as typeof import('../ipc/telegram/telegramUserIpc')).registerTelegramUserIpc(),
  () => (require('../ipc/whatsapp/whatsappIpc') as typeof import('../ipc/whatsapp/whatsappIpc')).registerWhatsAppIpc(),
  () => (require('../ipc/instagram/instagramIpc') as typeof import('../ipc/instagram/instagramIpc')).registerInstagramIpc(),
  () => (require('../ipc/facebookPage/facebookPageIpc') as typeof import('../ipc/facebookPage/facebookPageIpc')).registerFacebookPageIpc(),
];

/**
 * Startup registration of the channels' IPC handlers (main.ts, right after registerDefaultChannelRuntimes) and of their
 * workflow node families (wa.*, ig.*, fbp.*). The families load the workflow engine, so they are registered here and not in
 * registerDefaultChannelRuntimes (which loginIpc also calls).
 */
export function registerChannelIpcs(): void {
  for (const register of CHANNEL_IPC_REGISTRARS) register();
  (require('../../src/services/workflow/families') as typeof import('../../src/services/workflow/families')).registerChannelWorkflowFamilies();
}
