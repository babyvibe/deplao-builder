/** Group management of a personal Telegram account, one object for the IPC layer (wired up in TelegramUserListener.ts). */
import { createTelegramGroupAdminLog } from './groupAdminLog';
import { createTelegramGroupLinks } from './groupLinks';
import { createTelegramGroupPeople } from './groupPeople';
import { createTelegramGroupSettings } from './groupSettings';
import type { TelegramManageDeps } from './manageContext';

export function createTelegramGroupManage(deps: TelegramManageDeps) {
  return {
    ...createTelegramGroupSettings(deps),
    ...createTelegramGroupLinks(deps),
    ...createTelegramGroupPeople(deps),
    ...createTelegramGroupAdminLog(deps),
  };
}

export type { TelegramManageDeps } from './manageContext';
export { buildTelegramManageState } from './groupSettings';
