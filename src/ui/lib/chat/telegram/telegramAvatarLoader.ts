/**
 * Avatars of Telegram 1:1 chats in the conversation list. The dialog sync of a newly added account downloads no avatars (bulk profile
 * downloads at login open many exported DC senders), so a row shown on screen without an avatar asks for it here: requests are gathered
 * for a moment and sent per account in batches (main resolves the users in one call, then downloads one small photo at a time). Each
 * chat is asked at most once per ASK_AGAIN_MS; a batch refused because the account is still connecting is sent again a little later.
 * Groups and channels go through groupAvatarLoader (getGroupInfo).
 */
import ipc from '@/lib/ipc';
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';

const BATCH_WAIT_MS = 300;
const BATCH_SIZE = 20;
const ASK_AGAIN_MS = 30 * 60_000;
const NOT_CONNECTED_RETRY_MS = 20_000;
const MAX_NOT_CONNECTED_RETRIES = 6;

const askedAt = new Map<string, number>();
const notConnectedRetries = new Map<string, number>();
const pending = new Map<string, Set<string>>();
let batchTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let running = false;

const keyOf = (accountId: string, userId: string) => `${accountId}\u0001${userId}`;

function queue(accountId: string, userId: string): void {
  let ids = pending.get(accountId);
  if (!ids) {
    ids = new Set();
    pending.set(accountId, ids);
  }
  ids.add(userId);
}

function scheduleBatch(): void {
  if (batchTimer) return;
  batchTimer = setTimeout(() => {
    batchTimer = null;
    void flush();
  }, BATCH_WAIT_MS);
}

/** A Telegram 1:1 chat row without an avatar came into view. */
export function requestTelegramUserAvatar(accountId: string, userId: string): void {
  if (!accountId || !userId || !/^\d+$/.test(userId)) return;
  // Employee machines show the Boss's avatars: the Boss downloads them for its own list
  if (useEmployeeStore.getState().mode === 'employee') return;
  const key = keyOf(accountId, userId);
  const at = askedAt.get(key);
  if (at && Date.now() - at < ASK_AGAIN_MS) return;
  askedAt.set(key, Date.now());
  queue(accountId, userId);
  scheduleBatch();
}

async function flush(): Promise<void> {
  if (running) {
    scheduleBatch();
    return;
  }
  running = true;
  let retryLater = false;
  try {
    const work = [...pending.entries()].map(([accountId, ids]) => [accountId, [...ids]] as const);
    pending.clear();
    for (const [accountId, ids] of work) {
      for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        const chatIds = ids.slice(i, i + BATCH_SIZE);
        let res: { success?: boolean; avatars?: Record<string, string>; retry?: boolean } | null = null;
        try {
          res = (await ipc.telegramUser?.hydrateAvatars?.({ accountId, chatIds })) ?? null;
        } catch {
          res = null;
        }
        if (res?.success) {
          for (const [contactId, avatarUrl] of Object.entries(res.avatars || {})) {
            if (avatarUrl) useChatStore.getState().updateContact(accountId, { contact_id: contactId, avatar_url: avatarUrl });
          }
        } else if (res?.retry) {
          for (const id of chatIds) {
            const key = keyOf(accountId, id);
            const tries = (notConnectedRetries.get(key) || 0) + 1;
            if (tries > MAX_NOT_CONNECTED_RETRIES) continue;
            notConnectedRetries.set(key, tries);
            queue(accountId, id);
            retryLater = true;
          }
        }
      }
    }
  } finally {
    running = false;
  }
  if (retryLater && !retryTimer) {
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void flush();
    }, NOT_CONNECTED_RETRY_MS);
  }
}

/** Test only. */
export function __resetTelegramAvatarLoaderForTests(): void {
  askedAt.clear();
  notConnectedRetries.clear();
  pending.clear();
  if (batchTimer) clearTimeout(batchTimer);
  if (retryTimer) clearTimeout(retryTimer);
  batchTimer = null;
  retryTimer = null;
  running = false;
}
