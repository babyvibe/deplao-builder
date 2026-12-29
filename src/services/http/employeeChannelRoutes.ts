/**
 * employeeChannelRoutes.ts: the Facebook IPC handlers (electron/ipc/facebook/facebookIpc.ts), personal Telegram
 * (electron/ipc/telegram/telegramUserIpc.ts) and Telegram bots (telegramIpc.ts, telegramBotGroupIpc.ts) in employee mode. Shared pure
 * logic: the employee machine routes calls (proxyHelper.employeeRoutedIpcMain), Boss checks them (proxyActionPolicy: channel list,
 * module permissions, accounts, "nhân viên nào đã gửi" (which employee sent it)), and the tests (proxyActionPolicy.test.ts scans the IPC files).
 *
 * Facebook sessions (cookies, MQTT, E2EE) and Telegram (MTProto, bots) run only on the Boss machine. Previously the IPC files were unaware of
 * employee mode: sending, reactions, unsend, edit, read, typing, forward, pin, polls, group actions… from an employee ran on the employee machine itself
 * (no session there), so everything failed. Every handler belongs to EXACTLY one group (a new unclassified handler turns the test red):
 *   - proxy: per-account chat actions + reads that need the session / Boss DB → sent to Boss (/api/proxy/action), which waits and returns the REAL
 *     result of the handler on Boss. Account = `params.accountId` (Boss requires it, and it must be assigned); files in the params are uploaded
 *     to Boss first (the same PROXY_FILE_PATH_FIELDS list that Boss checks).
 *   - boss_only: add / delete / log in / connect accounts, cookies, E2EE, session status → the employee machine returns a clear error
 *     and does not run locally (the employee machine has no session; account status comes from the snapshot + Boss relay events).
 *   - local: utilities of the machine in use (cancel the login window, scan tabs / history stored locally, report that the network is back).
 *
 * The tables live in ./employeeRoutes/, one file per channel (facebook.ts, telegram.ts…) plus shared.ts; this file
 * merges them. A new channel (wa:*, ig:*, fbp:*) adds one file and one line to CHANNEL_ROUTE_TABLES.
 */

import type { EmployeeChannelSpec } from './employeeRoutes/shared';
import { FACEBOOK_CHANNEL_ROUTES } from './employeeRoutes/facebook';
import { TELEGRAM_USER_CHANNEL_ROUTES } from './employeeRoutes/telegram';
import { TELEGRAM_BOT_CHANNEL_ROUTES } from './employeeRoutes/telegramBot';
import { TELEGRAM_BOT_GROUP_ROUTES } from './employeeRoutes/telegramBotGroups';
import { WA_CHANNEL_ROUTES } from './employeeRoutes/whatsapp';
import { IG_CHANNEL_ROUTES } from './employeeRoutes/instagram';
import { FBP_CHANNEL_ROUTES } from './employeeRoutes/facebook_page';

export {
  BOSS_ONLY_CHANNEL_CODE, BOSS_ONLY_CHANNEL_ERROR, PROXY_DEFAULT_TIMEOUT_MS, PROXY_MEDIUM_TIMEOUT_MS, PROXY_SLOW_TIMEOUT_MS,
} from './employeeRoutes/shared';
export type { EmployeeChannelRoute, EmployeeChannelSpec } from './employeeRoutes/shared';
export {
  FACEBOOK_CHANNEL_ROUTES, TELEGRAM_USER_CHANNEL_ROUTES, TELEGRAM_BOT_CHANNEL_ROUTES, TELEGRAM_BOT_GROUP_ROUTES, WA_CHANNEL_ROUTES, IG_CHANNEL_ROUTES,
  FBP_CHANNEL_ROUTES,
};

/** Per-channel route tables, one line per channel (Telegram bots: two, one per IPC file). */
export const CHANNEL_ROUTE_TABLES: Readonly<Record<string, Readonly<Record<string, EmployeeChannelSpec>>>> = Object.freeze({
  facebook: FACEBOOK_CHANNEL_ROUTES,
  telegram_user: TELEGRAM_USER_CHANNEL_ROUTES,
  telegram_bot: TELEGRAM_BOT_CHANNEL_ROUTES,
  telegram_bot_groups: TELEGRAM_BOT_GROUP_ROUTES,
  whatsapp: WA_CHANNEL_ROUTES,
  instagram: IG_CHANNEL_ROUTES,
  facebook_page: FBP_CHANNEL_ROUTES,
});

/** Merges the tables; an IPC channel listed by two tables is a bug (one of them would be silently dropped). */
export function mergeChannelRouteTables(
  tables: Readonly<Record<string, Readonly<Record<string, EmployeeChannelSpec>>>>,
): Readonly<Record<string, EmployeeChannelSpec>> {
  const merged: Record<string, EmployeeChannelSpec> = {};
  const owner: Record<string, string> = {};
  for (const [table, routes] of Object.entries(tables)) {
    for (const [name, spec] of Object.entries(routes)) {
      if (Object.prototype.hasOwnProperty.call(merged, name)) {
        throw new Error(`Employee route ${name} is listed by both ${owner[name]} and ${table}`);
      }
      merged[name] = spec;
      owner[name] = table;
    }
  }
  return Object.freeze(merged);
}

const ALL_ROUTES: Readonly<Record<string, EmployeeChannelSpec>> = mergeChannelRouteTables(CHANNEL_ROUTE_TABLES);

/** How a personal Facebook / Telegram channel is handled in employee mode; null = channel not in the table (unchanged). */
export function employeeChannelSpec(channel: string): EmployeeChannelSpec | null {
  const name = String(channel || '');
  return Object.prototype.hasOwnProperty.call(ALL_ROUTES, name) ? ALL_ROUTES[name] : null;
}

/** Facebook / Telegram channels that employees send up to Boss (account = `params.accountId`, Boss requires it and checks it). */
export function isAccountChannelProxy(channel: string): boolean {
  return employeeChannelSpec(channel)?.route === 'proxy';
}

/** Names of the Facebook / Telegram proxy channels: Boss adds them to the EMPLOYEE_PROXY_IPC_CHANNELS closed list. */
export const ACCOUNT_CHANNEL_PROXY_NAMES: readonly string[] = Object.freeze(
  Object.keys(ALL_ROUTES).filter((name) => ALL_ROUTES[name].route === 'proxy'),
);
