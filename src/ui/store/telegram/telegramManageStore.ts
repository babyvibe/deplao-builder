/**
 * Settings of Telegram groups and channels as Telegram last told them, shared by the info panel (people waiting to join), the member
 * list (what the account may do with a member) and the management screen: one read serves all three.
 *
 * A changed setting shows at once and goes out in the background, one after another, also when the screen is closed meanwhile. A
 * refused change goes back and its reason stays next to the control, with the change to try again.
 * Tested in src/__tests__/telegram/manageSettings.test.ts.
 */
import { create } from 'zustand';
import ipc from '@/lib/ipc';
import { previewSettingChange, queueSettingChange } from '@/lib/telegram/manageSettings';
import { tr } from '../../../shared/i18n';
import type { TelegramSettingChange, TelegramSettingName } from '../../../shared/telegram/groupManage';
import type { TelegramManageClient } from '../../../shared/telegram/groupManageApi';
import type { TelegramChatSettings } from '../../../shared/telegram/telegramQuickModel';

export interface TelegramManageRef {
  accountId: string;
  chatId: string;
  /** `telegram_bot` or `telegram_user`: which kind of account asks. */
  channel: string;
}

export type TelegramSettingSave =
  | { state: 'saving' }
  /** Shown for two seconds. */
  | { state: 'saved' }
  | { state: 'failed'; error: string; change: TelegramSettingChange };

export interface TelegramManageEntry {
  /** null = never read, or not readable (see `error`). */
  settings: TelegramChatSettings | null;
  loading: boolean;
  /** Why the last read failed ('' = it did not); the settings are then older ones. */
  error: string;
  /** ms */
  loadedAt: number;
  /** Changes on their way; the first one is being sent. */
  queue: TelegramSettingChange[];
  saves: Partial<Record<TelegramSettingName, TelegramSettingSave>>;
}

interface TelegramManageStore {
  entries: Record<string, TelegramManageEntry>;
  /** Reads the settings; `maxAgeMs` = younger ones are good enough. */
  load: (ref: TelegramManageRef, options?: { maxAgeMs?: number }) => Promise<void>;
  /** Reads again a moment after the last call: approving ten people one by one costs one read. */
  refreshSoon: (ref: TelegramManageRef) => void;
  change: (ref: TelegramManageRef, change: TelegramSettingChange) => void;
  /** Something saved through its own call (description, link…): shown without another read. */
  patch: (ref: TelegramManageRef, change: (settings: TelegramChatSettings) => TelegramChatSettings) => void;
  setRequestsPending: (ref: TelegramManageRef, pending: number) => void;
}

const EMPTY: TelegramManageEntry = { settings: null, loading: false, error: '', loadedAt: 0, queue: [], saves: {} };
const SAVED_SHOWN_MS = 2000;
const REFRESH_DELAY_MS = 1200;

export const telegramManageKey = (ref: Pick<TelegramManageRef, 'accountId' | 'chatId'>): string => `${ref.accountId}:${ref.chatId}`;

/** Calls of the kind of account the chat belongs to. */
export function telegramManageClient(channel: string): TelegramManageClient {
  return (channel === 'telegram_bot' ? ipc.telegram : ipc.telegramUser) as TelegramManageClient;
}

const params = ({ accountId, chatId }: TelegramManageRef) => ({ accountId, chatId });

export const useTelegramManageStore = create<TelegramManageStore>((set, get) => {
  const reads = new Map<string, Promise<void>>();
  const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Changes saved per chat: a read that started before one of them brings old values. */
  const savedChanges = new Map<string, number>();

  const entryOf = (key: string) => get().entries[key] ?? EMPTY;
  const put = (key: string, change: Partial<TelegramManageEntry>) => set((state) => ({
    entries: { ...state.entries, [key]: { ...(state.entries[key] ?? EMPTY), ...change } },
  }));
  const putSave = (key: string, setting: TelegramSettingName, save: TelegramSettingSave | undefined) => (
    put(key, { saves: { ...entryOf(key).saves, [setting]: save } })
  );

  async function sendQueue(ref: TelegramManageRef): Promise<void> {
    const key = telegramManageKey(ref);
    for (let change = entryOf(key).queue[0]; change; change = entryOf(key).queue[0]) {
      let error = '';
      let answer: TelegramChatSettings | undefined;
      try {
        const res = await telegramManageClient(ref.channel).updateChatSetting({ ...params(ref), change });
        if (res?.success) answer = res.settings;
        else error = res?.error || tr('Telegram không trả lời');
      } catch (err: any) {
        error = err?.message || tr('Telegram không trả lời');
      }
      const { queue, settings } = entryOf(key);
      const rest = queue.slice(1);
      const { setting } = change;
      if (!error) savedChanges.set(key, (savedChanges.get(key) || 0) + 1);
      put(key, {
        queue: rest,
        ...(!error && settings ? { settings: answer ?? previewSettingChange(settings, change), loadedAt: Date.now() } : {}),
      });
      // The same setting is still on its way with newer values: that answer decides
      if (rest.some((item) => item.setting === setting)) continue;
      const save: TelegramSettingSave = error ? { state: 'failed', error, change } : { state: 'saved' };
      putSave(key, setting, save);
      if (!error) {
        setTimeout(() => {
          if (entryOf(key).saves[setting] === save) putSave(key, setting, undefined);
        }, SAVED_SHOWN_MS);
      }
    }
  }

  return {
    entries: {},

    load: (ref, { maxAgeMs = 0 } = {}) => {
      const key = telegramManageKey(ref);
      const known = entryOf(key);
      if (known.settings && Date.now() - known.loadedAt < maxAgeMs) return Promise.resolve();
      const running = reads.get(key);
      if (running) return running;
      put(key, { loading: true });
      const savedBefore = savedChanges.get(key) || 0;
      const read = (async () => {
        try {
          const res = await telegramManageClient(ref.channel).getChatSettings(params(ref));
          if (!res?.success || !res.settings) put(key, { error: res?.error || tr('Không đọc được cài đặt') });
          else if ((savedChanges.get(key) || 0) === savedBefore) put(key, { settings: res.settings, loadedAt: Date.now(), error: '' });
        } catch (err: any) {
          put(key, { error: err?.message || tr('Không đọc được cài đặt') });
        } finally {
          reads.delete(key);
          put(key, { loading: false });
        }
      })();
      reads.set(key, read);
      return read;
    },

    refreshSoon: (ref) => {
      const key = telegramManageKey(ref);
      clearTimeout(refreshTimers.get(key));
      refreshTimers.set(key, setTimeout(() => {
        refreshTimers.delete(key);
        void get().load(ref);
      }, REFRESH_DELAY_MS));
    },

    change: (ref, change) => {
      const key = telegramManageKey(ref);
      const { settings, queue } = entryOf(key);
      if (!settings) return;
      put(key, { queue: queueSettingChange(queue, change) });
      putSave(key, change.setting, { state: 'saving' });
      if (!queue.length) void sendQueue(ref);
    },

    patch: (ref, change) => {
      const key = telegramManageKey(ref);
      const { settings } = entryOf(key);
      if (!settings) return;
      savedChanges.set(key, (savedChanges.get(key) || 0) + 1);
      put(key, { settings: change(settings) });
    },

    setRequestsPending: (ref, pending) => {
      const { settings } = entryOf(telegramManageKey(ref));
      if (!settings?.manage || settings.manage.requestsPending === pending) return;
      put(telegramManageKey(ref), { settings: { ...settings, manage: { ...settings.manage, requestsPending: pending } } });
    },
  };
});

/** The settings with the changes on their way already applied. */
export function shownTelegramSettings(entry: TelegramManageEntry | undefined): TelegramChatSettings | null {
  if (!entry?.settings) return null;
  return entry.queue.reduce(previewSettingChange, entry.settings);
}
