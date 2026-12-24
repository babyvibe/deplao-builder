/**
 * Commands of the bots that Telegram user accounts chat with: the Menu button and the "/" suggestions of the composer.
 * One list per account and bot. The known list shows at once and is read again each time it opens, because the owner of
 * the bot can change it at any moment. Tested in src/__tests__/telegram/botCommands.test.ts.
 */
import { create } from 'zustand';
import ipc from '@/lib/ipc';

export interface BotCommandItem {
  /** Without "/". */
  command: string;
  description: string;
}

interface BotCommandState {
  /** By botListKey; no entry = never read. */
  lists: Record<string, BotCommandItem[]>;
  reading: Record<string, boolean>;
  refresh: (accountId: string, botId: string) => Promise<void>;
}

export const botListKey = (accountId?: string | null, botId?: string | null): string => `${accountId || ''}:${botId || ''}`;

export const useBotCommandStore = create<BotCommandState>((set, get) => ({
  lists: {},
  reading: {},

  refresh: async (accountId, botId) => {
    const key = botListKey(accountId, botId);
    if (!accountId || !botId || get().reading[key]) return;
    set((state) => ({ reading: { ...state.reading, [key]: true } }));
    try {
      const res = await ipc.telegramUser?.getBotCommands({ accountId, botId });
      const commands = res?.success ? res.commands : undefined;
      if (commands) set((state) => ({ lists: { ...state.lists, [key]: commands } }));
    } catch {
      // The list known from before stays
    } finally {
      set((state) => ({ reading: { ...state.reading, [key]: false } }));
    }
  },
}));
