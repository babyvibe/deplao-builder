/**
 * Settings of one Telegram group / channel for a component: what they are (changes on their way included), what this account may
 * change, and the calls to change them. Data and queue live in store/telegram/telegramManageStore.
 */
import { useCallback, useEffect, useMemo } from 'react';
import ipc from '@/lib/ipc';
import {
  shownTelegramSettings, telegramManageClient, telegramManageKey, useTelegramManageStore,
  type TelegramManageRef, type TelegramSettingSave,
} from '@/store/telegram/telegramManageStore';
import {
  telegramManageAccess, type TelegramManageAccess, type TelegramManageState, type TelegramSettingChange, type TelegramSettingName,
} from '../../../shared/telegram/groupManage';
import type { TelegramManageClient } from '../../../shared/telegram/groupManageApi';
import type { TelegramChatSettings } from '../../../shared/telegram/telegramQuickModel';

export interface TelegramManageView {
  accountId: string;
  chatId: string;
  channel: string;
  bot: boolean;
  api: TelegramManageClient;
  settings: TelegramChatSettings | null;
  /** Missing while loading, and when Boss runs an older version. */
  manage: TelegramManageState | null;
  access: TelegramManageAccess | null;
  loading: boolean;
  error: string;
  saves: Partial<Record<TelegramSettingName, TelegramSettingSave>>;
  reload: () => Promise<void>;
  /** Reads again a moment after the last change made through another call. */
  refreshSoon: () => void;
  change: (change: TelegramSettingChange) => void;
  patch: (change: (settings: TelegramChatSettings) => TelegramChatSettings) => void;
}

const NO_SAVES = {};

/**
 * `maxAgeMs`: settings read less than this long ago are not read again when the component appears. `delayMs`: wait this long first, so
 * going quickly through the chat list does not ask Telegram about every group on the way.
 */
export function useTelegramManage(
  { accountId, chatId, channel }: TelegramManageRef,
  { enabled = true, maxAgeMs = 60_000, delayMs = 0 }: { enabled?: boolean; maxAgeMs?: number; delayMs?: number } = {},
): TelegramManageView {
  const entry = useTelegramManageStore((state) => state.entries[telegramManageKey({ accountId, chatId })]);
  const ref = useMemo<TelegramManageRef>(() => ({ accountId, chatId, channel }), [accountId, chatId, channel]);

  useEffect(() => {
    if (!enabled || !accountId || !chatId) return undefined;
    const read = () => void useTelegramManageStore.getState().load(ref, { maxAgeMs });
    if (!delayMs) { read(); return undefined; }
    const timer = setTimeout(read, delayMs);
    return () => clearTimeout(timer);
  }, [ref, enabled, maxAgeMs, delayMs]); // eslint-disable-line react-hooks/exhaustive-deps

  // People asking to join, live
  useEffect(() => {
    if (!enabled) return undefined;
    return ipc.on('event:telegramJoinRequests', (data: { zaloId: string; threadId: string; pending: number }) => {
      if (String(data?.zaloId) !== accountId || String(data?.threadId) !== chatId) return;
      useTelegramManageStore.getState().setRequestsPending(ref, Number(data.pending) || 0);
    });
  }, [ref, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const settings = useMemo(() => shownTelegramSettings(entry), [entry?.settings, entry?.queue]); // eslint-disable-line react-hooks/exhaustive-deps
  const manage = settings?.manage ?? null;
  const access = useMemo(() => (manage ? telegramManageAccess(manage.facts) : null), [manage]);

  const reload = useCallback(() => useTelegramManageStore.getState().load(ref), [ref]);
  const refreshSoon = useCallback(() => useTelegramManageStore.getState().refreshSoon(ref), [ref]);
  const change = useCallback((next: TelegramSettingChange) => useTelegramManageStore.getState().change(ref, next), [ref]);
  const patch = useCallback<TelegramManageView['patch']>((next) => useTelegramManageStore.getState().patch(ref, next), [ref]);

  return {
    accountId, chatId, channel, bot: channel === 'telegram_bot', api: telegramManageClient(channel),
    settings, manage, access,
    loading: !!entry?.loading, error: entry?.error || '', saves: entry?.saves ?? NO_SAVES,
    reload, refreshSoon, change, patch,
  };
}
