/**
 * "Tải tin nhắn cũ" calls per channel, with one answer shape: Facebook through ipc.fb (its own service), personal Telegram
 * through ipc.telegramUser, Instagram / WhatsApp / Facebook Page through their typed facades (igIpc / waIpc / fbpIpc). Statuses always carry their
 * channel.
 */
import ipc from '@/lib/ipc';
import { igIpc } from '@/lib/instagram/igIpc';
import { waIpc } from '@/lib/whatsapp/waIpc';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import type { HistorySyncChannel, HistorySyncRange, HistorySyncStatus } from '../../../../shared/chat/historySync';

export interface HistorySyncAnswer {
  success: boolean;
  status?: HistorySyncStatus | null;
  error?: string;
}

function withChannel(channel: HistorySyncChannel, res: any): HistorySyncAnswer {
  if (!res || typeof res !== 'object') return { success: false };
  const status = res.status ? { ...res.status, channel } as HistorySyncStatus : res.status ?? null;
  return { success: !!res.success, status, ...(res.error ? { error: String(res.error) } : {}) };
}

function notAvailable(): HistorySyncAnswer {
  return { success: false, error: 'IPC not available' };
}

/** Channel bridge call: a missing bridge rejects, answered like a failed call. */
async function viaBridge(channel: HistorySyncChannel, call: () => Promise<unknown>): Promise<HistorySyncAnswer> {
  try {
    return withChannel(channel, await call());
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function startHistorySync(channel: HistorySyncChannel, accountId: string, range: HistorySyncRange): Promise<HistorySyncAnswer> {
  const params = { accountId, fromTs: range.fromTs, toTs: range.toTs };
  switch (channel) {
    case 'facebook':
      return ipc.fb?.startHistorySync ? withChannel(channel, await ipc.fb.startHistorySync(params)) : notAvailable();
    case 'telegram_user':
      return ipc.telegramUser?.startHistorySync ? withChannel(channel, await ipc.telegramUser.startHistorySync(params)) : notAvailable();
    case 'instagram':
      return viaBridge(channel, () => igIpc.startHistorySync(params));
    case 'whatsapp':
      return viaBridge(channel, () => waIpc.startHistorySync(params));
    case 'facebook_page':
      return viaBridge(channel, () => fbpIpc.startHistorySync(params));
  }
}

export async function cancelHistorySync(channel: HistorySyncChannel, accountId: string): Promise<HistorySyncAnswer> {
  const params = { accountId };
  switch (channel) {
    case 'facebook':
      return ipc.fb?.cancelHistorySync ? withChannel(channel, await ipc.fb.cancelHistorySync(params)) : notAvailable();
    case 'telegram_user':
      return ipc.telegramUser?.cancelHistorySync ? withChannel(channel, await ipc.telegramUser.cancelHistorySync(params)) : notAvailable();
    case 'instagram':
      return viaBridge(channel, () => igIpc.cancelHistorySync(params));
    case 'whatsapp':
      return viaBridge(channel, () => waIpc.cancelHistorySync(params));
    case 'facebook_page':
      return viaBridge(channel, () => fbpIpc.cancelHistorySync(params));
  }
}

export async function getHistorySyncStatus(channel: HistorySyncChannel, accountId: string): Promise<HistorySyncAnswer> {
  const params = { accountId };
  switch (channel) {
    case 'facebook':
      return ipc.fb?.getHistorySyncStatus ? withChannel(channel, await ipc.fb.getHistorySyncStatus(params)) : notAvailable();
    case 'telegram_user':
      return ipc.telegramUser?.getHistorySyncStatus ? withChannel(channel, await ipc.telegramUser.getHistorySyncStatus(params)) : notAvailable();
    case 'instagram':
      return viaBridge(channel, () => igIpc.getHistorySyncStatus(params));
    case 'whatsapp':
      return viaBridge(channel, () => waIpc.getHistorySyncStatus(params));
    case 'facebook_page':
      return viaBridge(channel, () => fbpIpc.getHistorySyncStatus(params));
  }
}
