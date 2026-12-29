/**
 * zaloInitUtils.ts
 *
 * Account first-run initialization - syncs friends, labels, quick messages and
 * groups when a new (or previously-unseen) account first accesses the Chat view.
 * Message history is NOT loaded here: the user clicks "Đồng bộ tin nhắn từ điện thoại"
 * on the topbar (AccountInitPanel shows a hint). "Tin nhắn cũ" (old messages, requestOldMessages) has been removed.
 *
 * ┌─ runAccountInit ──────────────────────────────────────────────────────────┐
 * │  checks localStorage guard → checkAccountInitNeeds (fast DB reads)       │
 * │  → runs tasks concurrently:                                              │
 * │      friends          (getFriends API → saveFriends DB)                  │
 * │      labels           (getLabels API  → appStore.setLabels)              │
 * │      quickMessages    (getQuickMessageList API → bulkReplaceLocalQM DB)  │
 * │      groups           (syncZaloGroups: groups → members)                 │
 * │  → marks account as initialized in localStorage                          │
 * └───────────────────────────────────────────────────────────────────────────┘
 */

import DataAccessor, { isReadFailure } from '@/lib/data/DataAccessor';
import ipc from '@/lib/ipc';
import { DEFAULT_NON_ZALO_LABELS, createDefaultLabels } from '../labels/defaultLabels';
import { createDefaultQuickMessages } from '../accounts/accountDefaults';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useWorkspaceStore } from '@/store/app/workspaceStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { syncZaloGroups, SyncGroupsProgress } from './zaloGroupUtils';
import { syncZaloLabelsToLocalDB } from '../labels/labelUtils';
import { extractUserProfile } from '../../../utils/zalo/profileUtils';
import { fetchAllAliases } from './zaloAliasUtils';
import { tr } from '../../../shared/i18n';
import { isZalo } from '@/lib/channels/channelHelper';
import { useAccountStore } from '@/store/accounts/accountStore';

/**
 * True when the account is a Zalo account. Decided by the account's channel field, never by its id:
 * new ids (wa_<digits>, ig_<digits>) carry no 'fb:' / 'telegram' prefix to sniff.
 */
export function isZaloAccountId(accountId: string): boolean {
  const acc = useAccountStore.getState().accounts.find(a => a.zalo_id === accountId);
  return isZalo(acc?.channel);
}

// ── Public types ──────────────────────────────────────────────────────────────

export type InitTask = 'friends' | 'labels' | 'quickMessages' | 'groups';
export type InitTaskStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';

export interface InitTaskProgress {
  task: InitTask;
  status: InitTaskStatus;
  /** Items processed so far */
  current?: number;
  /** Total items for this task */
  total?: number;
  /** Short human-readable detail */
  detail?: string;
  /** Live group-sync progress object (groups task only, while running) */
  groupProgress?: SyncGroupsProgress;
}

export interface InitNeeds {
  friends: boolean;
  labels: boolean;
  quickMessages: boolean;
  groups: boolean;
  any: boolean;
}

export interface AccountInitOptions {
  activeAccountId: string;
  auth: { cookies: any; imei: string; userAgent: string };
  /** Called whenever a task's progress changes */
  onProgress: (task: InitTask, update: InitTaskProgress) => void;
  /** Pass a ref so the caller can abort (groups phase 2 only) */
  groupStopRef?: { current: boolean };
}

// ── LocalStorage persistence ──────────────────────────────────────────────────

/**
 * Bump this number whenever:
 *  - A new sync task is added (e.g. stickers, settings…)
 *  - An existing task's logic changes in a way that requires a re-sync
 *
 * All accounts whose stored version < SYNC_VERSION will re-run init.
 * First release of this feature → version 1 → every existing account is "unsynced".
 */
const SYNC_VERSION = 15;

/** After init is "done", re-verify local DB data at most once every 24 h. */
const LOCAL_DATA_CHECK_TTL = 24 * 60 * 60 * 1000;

interface InitRecord {
  version: number;
  completedAt: number;
  /** Timestamp of the last successful local-data verification pass. */
  localDataVerifiedAt?: number;
}

const INIT_KEY = (zaloId: string) => {
  const wsId = useWorkspaceStore.getState().activeWorkspaceId || 'default';
  return `zalo_account_init_${wsId}_${zaloId}`;
};

export function isAccountInitDone(zaloId: string): boolean {
  try {
    const raw = localStorage.getItem(INIT_KEY(zaloId));
    if (!raw) return false;
    const parsed: InitRecord = JSON.parse(raw);
    return parsed?.version >= SYNC_VERSION;
  } catch {
    return false;
  }
}

export function markAccountInitDone(zaloId: string): void {
  try {
    // Write a clean record - intentionally DO NOT spread the existing record.
    // Spreading would silently carry over any old `localDataVerifiedAt` value,
    // which would make Stage 2 skip the DB check on the next startup even if
    // the database was wiped or the storage path was changed.
    localStorage.setItem(INIT_KEY(zaloId), JSON.stringify({
      version: SYNC_VERSION,
      completedAt: Date.now(),
    } satisfies InitRecord));
  } catch {}
}

/**
 * Stamp localDataVerifiedAt without changing version/completedAt.
 * Called after a data-check pass that found all data present (no sync needed).
 */
function _markLocalDataVerified(zaloId: string): void {
  try {
    const raw = localStorage.getItem(INIT_KEY(zaloId));
    if (!raw) return;
    const record: InitRecord = JSON.parse(raw);
    record.localDataVerifiedAt = Date.now();
    localStorage.setItem(INIT_KEY(zaloId), JSON.stringify(record));
  } catch {}
}

function _wasLocalDataRecentlyVerified(zaloId: string): boolean {
  try {
    const raw = localStorage.getItem(INIT_KEY(zaloId));
    if (!raw) return false;
    const record: InitRecord = JSON.parse(raw);
    if (!record.localDataVerifiedAt) return false;
    return (Date.now() - record.localDataVerifiedAt) < LOCAL_DATA_CHECK_TTL;
  } catch { return false; }
}

// ── Needs check ───────────────────────────────────────────────────────────────

/**
 * Determines which sync tasks need to run for the given account.
 *
 * Three-stage logic:
 *
 *  Stage 1 - Never initialised (or outdated SYNC_VERSION):
 *    → force ALL 4 tasks to run.
 *
 *  Stage 2 - Already initialised AND local data was verified within the last 24 h:
 *    → nothing to do (fast path, no DB queries).
 *
 *  Stage 3 - Already initialised BUT local data has NOT been verified recently:
 *    → query the local DB for each persistent task (friends, quickMessages, groups).
 *    → if a table is empty, mark that task as needed so it re-syncs.
 *    → labels are NOT checked here because they live in appStore memory and are
 *      refreshed automatically during the normal Zalo connection flow.
 *
 * After Stage 3 resolves with "no needs", `localDataVerifiedAt` is stamped so
 * the check is skipped for the next 24 h.
 */
export async function checkAccountInitNeeds(zaloId: string): Promise<InitNeeds> {
  // Employee: the initial sync (friends, labels, quick messages, groups) is the owner's machine's job; the data is read from the owner's machine.
  // Previously "không chạy" (did not run) only happened because ipc.db.getContacts returned a stub and the `.filter` call threw an error that was swallowed.
  if (useEmployeeStore.getState().mode === 'employee') {
    return { friends: false, labels: false, quickMessages: false, groups: false, any: false };
  }

  // ── Stage 1: never done / outdated version ────────────────────────────────
  if (!isAccountInitDone(zaloId)) {
  }

  // ── Stage 2: done + recently verified ────────────────────────────────────
  if (_wasLocalDataRecentlyVerified(zaloId)) {
  }

  // ── Stage 3: done but stale - check actual local DB data ─────────────────
  const [friendsRes, qmRes, contactsRes, localLabelsRes] = await Promise.allSettled([
    DataAccessor.getFriends({ zaloId }),
    DataAccessor.getLocalQuickMessages({ zaloId }),
    ipc.db?.getContacts(zaloId),
    DataAccessor.getLocalLabels({ zaloId }),   // local_labels table (user-created labels)
  ]);

  const friendCount = friendsRes.status === 'fulfilled'
    ? (friendsRes.value?.friends?.length ?? 0)
    : 0;

  const qmCount = qmRes.status === 'fulfilled'
    ? (qmRes.value?.items?.length ?? 0)
    : 0;

  const allContacts: any[] = contactsRes.status === 'fulfilled'
    ? (contactsRes.value?.contacts ?? contactsRes.value ?? [])
    : [];
  const groupCount = (allContacts || []).filter((c: any) => c.contact_type === 'group').length;

  const localLabelCount = localLabelsRes.status === 'fulfilled'
    ? (localLabelsRes.value?.labels?.length ?? 0)
    : 0;

  // A read error (employee: lost connection to the owner's machine) is not an empty table: it does not trigger a re-sync (a sync could replace / copy
  // real data on the owner's machine) and does not stamp "đã kiểm tra" (checked): the next time it checks again.
  const readFailed = (r: PromiseSettledResult<any>) => r.status === 'fulfilled' && isReadFailure(r.value);
  const unverified = readFailed(friendsRes) || readFailed(qmRes) || readFailed(localLabelsRes);

  const needs = {
    friends:       friendCount === 0 && !readFailed(friendsRes),
    labels:        localLabelCount === 0 && !readFailed(localLabelsRes),  // local_labels DB (includes global labels visible to this account)
    quickMessages: qmCount === 0 && !readFailed(qmRes),
    groups:        groupCount === 0,
  };
  const any = needs.friends || needs.labels || needs.quickMessages || needs.groups;


  // If everything is present, stamp the verification timestamp now
  // so we skip this Stage-3 pass for the next 24 h.
  if (!any && !unverified) _markLocalDataVerified(zaloId);

  return { ...needs, any };
}

// ── Individual sync tasks ─────────────────────────────────────────────────────

async function _syncFriends(
  activeAccountId: string,
  auth: any,
  onProgress: (u: InitTaskProgress) => void,
): Promise<void> {
  onProgress({ task: 'friends', status: 'running', detail: tr('Đang tải danh sách bạn bè...') });
  try {
    const res = await ipc.zalo?.getFriends(auth);
    const data = res?.response;
    let list: any[] = [];
    if (Array.isArray(data)) list = data;
    else if (data && typeof data === 'object') list = Object.values(data);

    if (list.length > 0) {
      const normalized = list
        .map((f: any) => ({
          userId: f.userId || f.uid || '',
          displayName: f.displayName || f.zaloName || f.display_name || '',
          avatar: f.avatar || '',
          phoneNumber: f.phoneNumber || f.phone || '',
        }))
        .filter((f) => f.userId);
      await DataAccessor.saveFriends({ zaloId: activeAccountId, friends: normalized });

      // ── Step 2: Load aliases to update friend display names ──────────────
      onProgress({
        task: 'friends', status: 'running',
        current: normalized.length, total: normalized.length,
        detail: tr('Đang cập nhật biệt danh bạn bè...'),
      });
      let aliasCount = 0;
      try {
        const aliasItems = await fetchAllAliases(auth);
        for (const item of aliasItems) {
          if (item.alias && item.userId) {
            useChatStore.getState().updateContact(activeAccountId, {
              contact_id: item.userId,
              alias: item.alias,
            });
            DataAccessor.setContactAlias({ zaloId: activeAccountId, contactId: item.userId, alias: item.alias }).catch(() => {});
            aliasCount++;
          }
        }
      } catch {
        // Alias loading is non-fatal - continue to Step 3
      }

      // ── Step 3: Batch fetch gender/birthday via getUserInfo ──────────────
      onProgress({
        task: 'friends', status: 'running',
        detail: tr('Đang tải giới tính & sinh nhật bạn bè...'),
      });
      let profileCount = 0;
      const BATCH_SIZE = 40;
      try {
        for (let i = 0; i < normalized.length; i += BATCH_SIZE) {
          const batch = normalized.slice(i, i + BATCH_SIZE);
          const userIds = batch.map(f => f.userId);
          try {
            const uRes = await ipc.zalo?.getUserInfo({ auth, userId: userIds });
            if (uRes?.success && uRes.response) {
              const profiles: Record<string, any> = uRes.response.changed_profiles ?? {};
              const saves: Promise<any>[] = [];
              for (const uid of userIds) {
                const rawProfile = profiles[uid] ?? profiles[`${uid}_0`] ?? null;
                if (!rawProfile) continue;
                const { displayName, avatar, phone, gender, birthday } = extractUserProfile(rawProfile);
                if (gender !== null || birthday) {
                  saves.push(
                    DataAccessor.updateContactProfile({
                      zaloId: activeAccountId,
                      contactId: uid,
                      displayName, avatarUrl: avatar, phone,
                      gender, birthday,
                    }) ?? Promise.resolve()
                  );
                  profileCount++;
                }
              }
              if (saves.length > 0) await Promise.all(saves);
            }
          } catch (err) {
            console.warn('[zaloInitUtils] getUserInfo batch error:', err);
          }
          onProgress({
            task: 'friends', status: 'running',
            current: Math.min(i + BATCH_SIZE, normalized.length),
            total: normalized.length,
            detail: tr('Đang tải hồ sơ {{v1}}/{{count}}...', { v1: Math.min(i + BATCH_SIZE, normalized.length), count: normalized.length }),
          });
          // Small delay between batches to avoid rate limiting
          if (i + BATCH_SIZE < normalized.length) {
            await new Promise(r => setTimeout(r, 200));
          }
        }
      } catch (err) {
        console.warn('[zaloInitUtils] getUserInfo profile fetch error:', err);
      }

      // ── Done ────────────────────────────────────────────────────────────
      const details: string[] = [tr('{{count}} bạn bè', { count: normalized.length })];
      if (aliasCount > 0) details.push(tr('{{aliasCount}} biệt danh', { aliasCount }));
      if (profileCount > 0) details.push(tr('{{profileCount}} hồ sơ', { profileCount }));
      onProgress({
        task: 'friends', status: 'done',
        total: normalized.length, current: normalized.length,
        detail: details.join(', '),
      });
    } else {
      onProgress({ task: 'friends', status: 'done', detail: tr('Không có bạn bè') });
    }
  } catch (err: any) {
    onProgress({ task: 'friends', status: 'error', detail: err?.message || tr('Lỗi tải bạn bè') });
  }
}

// Default labels imported from shared utility: @/lib/labels/defaultLabels

async function _syncLabels(
  activeAccountId: string,
  auth: any,
  onProgress: (u: InitTaskProgress) => void,
): Promise<void> {
  onProgress({ task: 'labels', status: 'running', detail: tr('Đang tải nhãn...') });
  try {
    // Check if this is a Zalo account: use the account's channel field, ids like wa_<digits> / ig_<digits> carry no hint
    const accounts = useChatStore.getState().contacts;
    const isZaloAccount = isZaloAccountId(activeAccountId);

    if (isZaloAccount) {
      // ── Zalo: fetch labels from API ──────────────────────────────────────
      let zaloLabelData: any[] = [];
      let zaloLabelCount = 0;
      try {
        const res = await ipc.zalo?.getLabels({ auth });
        zaloLabelData = res?.response?.labelData ?? [];
        const version: number = res?.response?.version ?? 0;
        if (zaloLabelData.length > 0) {
          const store = useAppStore.getState();
          store.setLabels(activeAccountId, zaloLabelData);
          store.setLabelsVersion?.(activeAccountId, version);
          zaloLabelCount = zaloLabelData.length;
        }
      } catch { /* non-fatal */ }

      let zaloToLocalCount = 0;
      if (zaloLabelCount > 0) {
        try {
          zaloToLocalCount = await syncZaloLabelsToLocalDB({
            zaloLabels: zaloLabelData,
            activeZaloId: activeAccountId,
            mode: 'merge',
          });
        } catch { /* non-fatal */ }
      }

      const details: string[] = [];
      if (zaloLabelCount > 0) details.push(tr('{{zaloLabelCount}} nhãn Zalo', { zaloLabelCount }));
      if (zaloToLocalCount > 0) details.push(tr('{{zaloToLocalCount}} nhãn → local DB', { zaloToLocalCount }));
      onProgress({
        task: 'labels', status: 'done',
        total: zaloLabelCount, current: zaloLabelCount,
        detail: details.length > 0 ? details.join(', ') : tr('Không có nhãn'),
      });
    } else {
      // ── Facebook/Telegram: create default labels ────────────────────────────
      const createdCount = await createDefaultLabels(activeAccountId);
      onProgress({
        task: 'labels', status: 'done',
        total: DEFAULT_NON_ZALO_LABELS.length,
        current: createdCount,
        detail: tr('Đã tạo {{createdCount}} nhãn mặc định', { createdCount }),
      });
    }
  } catch (err: any) {
    onProgress({ task: 'labels', status: 'error', detail: err?.message || tr('Lỗi tải nhãn') });
  }
}

async function _syncQuickMessages(
  activeAccountId: string,
  auth: any,
  onProgress: (u: InitTaskProgress) => void,
): Promise<void> {
  onProgress({ task: 'quickMessages', status: 'running', detail: tr('Đang tải tin nhắn nhanh...') });
  try {
    const res = await ipc.zalo?.getQuickMessageList({ auth });
    const items: any[] = res?.response?.items ?? [];

    if (items.length > 0) {
      // ── Zalo API has data → save to local DB ────────────────────────────
      const mapped = items.map((i: any) => ({
        keyword: i.keyword || '',
        title: i.message?.title || '',
        media: i.media || undefined,
      }));
      await DataAccessor.bulkReplaceLocalQuickMessages({ zaloId: activeAccountId, items: mapped });
      onProgress({
        task: 'quickMessages', status: 'done',
        total: items.length, current: items.length,
        detail: tr('{{count}} tin nhắn nhanh', { count: items.length }),
      });
    } else {
      // ── Zalo API returned 0 → try to clone from another account ─────────
      const allRes = await DataAccessor.getAllLocalQuickMessages();
      const others: any[] = (allRes?.items || []).filter(
        (item: any) => item.owner_zalo_id && item.owner_zalo_id !== activeAccountId,
      );

      if (others.length > 0) {
        // Pick the account with the most QMs as the source
        const countByAccount: Record<string, number> = {};
        for (const item of others) {
          countByAccount[item.owner_zalo_id] = (countByAccount[item.owner_zalo_id] || 0) + 1;
        }
        const [sourceId, cnt] = Object.entries(countByAccount).sort((a, b) => b[1] - a[1])[0];
        await DataAccessor.cloneLocalQuickMessages({ sourceZaloId: sourceId, targetZaloId: activeAccountId });
        onProgress({
          task: 'quickMessages', status: 'done',
          total: cnt, current: cnt,
          detail: tr('Đã sao chép {{cnt}} tin nhắn nhanh', { cnt }),
        });
      } else {
        const created = await createDefaultQuickMessages(activeAccountId);
        onProgress({
          task: 'quickMessages', status: 'done',
          total: created, current: created,
          detail: created > 0
            ? tr('Đã tạo {{count}} mẫu tin nhắn nhanh', { count: created })
            : tr('Không có tin nhắn nhanh'),
        });
      }
    }
  } catch (err: any) {
    onProgress({ task: 'quickMessages', status: 'error', detail: err?.message || tr('Lỗi tải tin nhắn nhanh') });
  }
}

// ── Main init runner ──────────────────────────────────────────────────────────

/**
 * Runs all init sync tasks for the given account.
 * Tasks already satisfied (data exists in DB/store) are marked 'skipped'.
 * Records completion in localStorage so it never runs again for this account.
 *
 *   friends, labels, quickMessages, groups - run concurrently
 */
export async function runAccountInit(opts: AccountInitOptions): Promise<void> {
  const { activeAccountId, auth, onProgress, groupStopRef } = opts;

  const needs = await checkAccountInitNeeds(activeAccountId);

  if (!needs.any) {
    markAccountInitDone(activeAccountId);
    return;
  }

  // Announce initial status for every task
  const allTasks: InitTask[] = ['friends', 'labels', 'quickMessages', 'groups'];
  for (const task of allTasks) {
    onProgress(task, {
      task,
      status: (needs as unknown as Record<string, boolean>)[task] ? 'pending' : 'skipped',
    });
  }

  const promises: Promise<void>[] = [];

  if (needs.friends) {
    promises.push(
      _syncFriends(activeAccountId, auth, (u) => onProgress('friends', u)),
    );
  }

  if (needs.labels) {
    promises.push(
      _syncLabels(activeAccountId, auth, (u) => onProgress('labels', u)),
    );
  }

  if (needs.quickMessages) {
    promises.push(
      _syncQuickMessages(activeAccountId, auth, (u) => onProgress('quickMessages', u)),
    );
  }

  // ── Groups sync ─────────────────────────────────────────────────────
  if (needs.groups) {
    const groupsChain = async () => {
      // Phase 1: Sync groups (if needed)
      if (needs.groups) {
        onProgress('groups', {
          task: 'groups', status: 'running', detail: tr('Đang đồng bộ nhóm...'),
        });
        try {
          await syncZaloGroups({
            activeAccountId,
            auth,
            stopRef: groupStopRef,
            onProgress: (p: SyncGroupsProgress) => {
              onProgress('groups', {
                task: 'groups',
                status: 'running',
                current: p.phase === 'groups' ? p.current : (p.groupCurrent ?? 0),
                total:   p.phase === 'groups' ? p.total   : (p.groupTotal   ?? 1),
                detail:
                  p.phase === 'groups'
                    ? tr('Đồng bộ nhóm {{current}}/{{total}}', { current: p.current, total: p.total })
                    : tr('Tải thành viên{{v1}}', { v1: p.currentGroupName ? ': ' + p.currentGroupName : '' }),
                groupProgress: p,
              });
            },
            onGroupEnriched: async () => {
              // onProgress is already called inside the syncZaloGroups onProgress callback.
            },
          });
          onProgress('groups', { task: 'groups', status: 'done', detail: tr('Đã đồng bộ nhóm') });
        } catch (err: any) {
          onProgress('groups', {
            task: 'groups', status: 'error',
            detail: err?.message || tr('Lỗi đồng bộ nhóm'),
          });
        }
      }

    };
    promises.push(groupsChain());
  }

  await Promise.allSettled(promises);
  markAccountInitDone(activeAccountId);
  // Stamp verified-at so Stage 2 fast-paths the next 24 h.
  // This prevents the panel from re-appearing every startup when a task
  // (e.g. labels) legitimately found nothing to sync/clone.
  _markLocalDataVerified(activeAccountId);
}

