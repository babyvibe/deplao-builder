/**
 * IPC actions of "Tải tin nhắn cũ" for personal Telegram, Instagram and WhatsApp (`<prefix>:startHistorySync`,
 * `cancelHistorySync`, `getHistorySyncStatus`): the same payload and answers as the Facebook handlers
 * ({ accountId, fromTs, toTs } in ms, null = no limit), so the renderer drives every channel the same way. Boss only:
 * the run belongs to the machine that holds the connection.
 */
import Logger from '../../../utils/Logger';
import { tr } from '../../../shared/i18n';
import type { HistorySyncStatus } from '../../../shared/chat/historySync';
import HistoryRangeSyncService, { type HistorySyncDriver } from './HistoryRangeSyncService';

export interface HistorySyncStartPayload {
  accountId?: string;
  fromTs?: number | null;
  toTs?: number | null;
}

export type HistorySyncAnswer = { success: boolean; status?: HistorySyncStatus | null; error?: string };

export function startHistoryRangeSync(payload: HistorySyncStartPayload | null | undefined, driverFor: (accountId: string) => HistorySyncDriver): HistorySyncAnswer {
  const accountId = String(payload?.accountId || '');
  if (!accountId) return { success: false, error: tr('Thiếu tài khoản') };
  try {
    return HistoryRangeSyncService.getInstance().start(accountId, driverFor(accountId), {
      fromTs: payload?.fromTs ?? null,
      toTs: payload?.toTs ?? null,
    });
  } catch (err: any) {
    Logger.error(`[HistorySync] start ${accountId} error: ${err?.message || err}`);
    return { success: false, error: err?.message || String(err) };
  }
}

export function cancelHistoryRangeSync(payload: { accountId?: string } | null | undefined): HistorySyncAnswer {
  return HistoryRangeSyncService.getInstance().cancel(String(payload?.accountId || ''));
}

export function getHistoryRangeSyncStatus(payload: { accountId?: string } | null | undefined): HistorySyncAnswer {
  return { success: true, status: HistoryRangeSyncService.getInstance().getStatus(String(payload?.accountId || '')) };
}

/**
 * The same actions for the channel bridges ('wa:*', 'ig:*'): their send services return a result without `success` (the
 * IPC wrapper adds it) and throw on failure (the wrapper answers { success: false, error, code }).
 */
export function historySyncBridgeActions(driverFor: (accountId: string) => HistorySyncDriver) {
  return {
    async startHistorySync(p: HistorySyncStartPayload) {
      const res = startHistoryRangeSync(p, driverFor);
      if (!res.success) throw Object.assign(new Error(res.error || tr('Đồng bộ thất bại')), { code: 'HISTORY_SYNC_REFUSED' });
      return { status: res.status ?? null };
    },
    async cancelHistorySync(p: { accountId?: string }) {
      const res = cancelHistoryRangeSync(p);
      return { cancelled: res.success, status: res.status ?? null };
    },
    async getHistorySyncStatus(p: { accountId?: string }) {
      return { status: getHistoryRangeSyncStatus(p).status ?? null };
    },
  };
}
