/**
 * Shared pieces of the employee-mode route tables (see ../employeeChannelRoutes.ts): policy types, timeouts and the
 * LOCAL / BOSS_ONLY / proxy(...) helpers every per-channel file uses.
 */

import { tr } from '../../../shared/i18n';

export type EmployeeChannelRoute = 'proxy' | 'boss_only' | 'local';

export interface EmployeeChannelSpec {
  route: EmployeeChannelRoute;
  /** Proxy channels: the employee needs ONE of these module permissions (EmployeeService ALL_MODULES). */
  modules?: readonly string[];
  /** Proxy channels: how long to wait for Boss to reply (ms). If not set → PROXY_DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number;
  /** A proxy channel that sends a new message into a conversation (a Telegram forward: several) → Boss records "nhân viên nào đã gửi" (which employee sent it) (relay:messageSentByEmployee). */
  send?: boolean;
}

/** Default timeout for /api/proxy/action (unchanged). */
export const PROXY_DEFAULT_TIMEOUT_MS = 30_000;
/** Text messages and loading history: Boss may wait up to ~60 s for Facebook / Telegram. */
export const PROXY_MEDIUM_TIMEOUT_MS = 60_000;
/** Sending files, re-syncing conversations, data scanning: under the 100 s limit of the Cloudflare tunnel. */
export const PROXY_SLOW_TIMEOUT_MS = 90_000;

/** Error returned when an employee calls an action that only Boss can perform (not run locally). */
export const BOSS_ONLY_CHANNEL_ERROR =
  tr('Thao tác này chỉ thực hiện trên máy Boss — thêm / xoá, đăng nhập và kết nối tài khoản Facebook / Telegram do Boss quản lý.');
export const BOSS_ONLY_CHANNEL_CODE = 'BOSS_ONLY';

export const CHAT = ['chat'] as const;
/** Block / add a contact: called from the chat window (profile, quick actions) and also used for contact management (the Friends page). */
export const FRIENDS_OR_CHAT = ['friends', 'chat'] as const;

export const BOSS_ONLY: EmployeeChannelSpec = Object.freeze<EmployeeChannelSpec>({ route: 'boss_only' });
export const LOCAL: EmployeeChannelSpec = Object.freeze<EmployeeChannelSpec>({ route: 'local' });
export const proxy = (modules: readonly string[] = CHAT, extra: Omit<EmployeeChannelSpec, 'route' | 'modules'> = {}): EmployeeChannelSpec =>
  Object.freeze<EmployeeChannelSpec>({ route: 'proxy', modules, ...extra });
