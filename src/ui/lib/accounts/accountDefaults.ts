/**
 * accountDefaults.ts - Default starter labels and quick messages for any account/channel.
 *
 * Ensures every newly added account (Zalo, Telegram, Facebook, Facebook Page, WhatsApp, Instagram)
 * starts with usable labels and 5 general-purpose quick reply templates (personal + work) if it
 * has none yet, so users immediately see how tags and /shortcuts work and can customize them.
 */

import DataAccessor, { isReadFailure } from '../data/DataAccessor';
import { createDefaultLabels } from '../labels/defaultLabels';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useWorkspaceStore } from '@/store/app/workspaceStore';
import { tr } from '../../../shared/i18n';

export interface DefaultQuickMessageTemplate {
  keyword: string;
  title: () => string;
}

/** 5 starter quick replies suitable for both personal and work chats. */
export const DEFAULT_QUICK_MESSAGES: readonly DefaultQuickMessageTemplate[] = [
  { keyword: 'chao',   title: () => tr('Chào bạn, mình có thể hỗ trợ gì cho bạn ạ?') },
  { keyword: 'ban',    title: () => tr('Hiện mình đang bận một chút, lát nữa mình nhắn lại ngay nhé.') },
  { keyword: 'camon',  title: () => tr('Cảm ơn bạn rất nhiều nhé!') },
  { keyword: 'diachi', title: () => tr('Bạn cho mình xin địa chỉ và số điện thoại liên hệ nhé.') },
  { keyword: 'chot',   title: () => tr('Ok bạn nhé, mình đã ghi nhận thông tin rồi ạ.') },
];

const SEED_VERSION = 1;
const inFlight = new Set<string>();

function seedStorageKey(accountId: string): string {
  const wsId = useWorkspaceStore.getState().activeWorkspaceId || 'default';
  return `deplao_account_defaults_v${SEED_VERSION}_${wsId}_${accountId}`;
}

function isAccountDefaultsSeeded(accountId: string): boolean {
  try {
    return localStorage.getItem(seedStorageKey(accountId)) === '1';
  } catch {
    return false;
  }
}

function markAccountDefaultsSeeded(accountId: string): void {
  try {
    localStorage.setItem(seedStorageKey(accountId), '1');
  } catch {}
}

/** Create the 5 starter quick messages for an account. Idempotent by keyword. */
export async function createDefaultQuickMessages(accountId: string): Promise<number> {
  let created = 0;
  for (const tpl of DEFAULT_QUICK_MESSAGES) {
    try {
      await DataAccessor.upsertLocalQuickMessage({
        zaloId: accountId,
        item: { keyword: tpl.keyword, title: tpl.title() },
      });
      created++;
    } catch { /* non-fatal, continue */ }
  }
  return created;
}

/**
 * Clone quick messages from the existing account with the most templates, or fall back to
 * the 5 starter templates when no account has quick messages yet.
 */
export async function seedQuickMessagesForAccount(accountId: string): Promise<{ source: 'cloned' | 'default' | 'existing' | 'failed'; count: number }> {
  try {
    const existingRes = await DataAccessor.getLocalQuickMessages({ zaloId: accountId });
    if (isReadFailure(existingRes)) return { source: 'failed', count: 0 };
    if ((existingRes?.items?.length || 0) > 0) {
      return { source: 'existing', count: existingRes.items.length };
    }

    const allRes = await DataAccessor.getAllLocalQuickMessages();
    const others: any[] = !isReadFailure(allRes)
      ? (allRes?.items || []).filter((item: any) => item.owner_zalo_id && item.owner_zalo_id !== accountId)
      : [];

    if (others.length > 0) {
      const countByAccount: Record<string, number> = {};
      for (const item of others) {
        countByAccount[item.owner_zalo_id] = (countByAccount[item.owner_zalo_id] || 0) + 1;
      }
      const [sourceId, cnt] = Object.entries(countByAccount).sort((a, b) => b[1] - a[1])[0];
      await DataAccessor.cloneLocalQuickMessages({ sourceZaloId: sourceId, targetZaloId: accountId });
      return { source: 'cloned', count: cnt };
    }

    const created = await createDefaultQuickMessages(accountId);
    return { source: 'default', count: created };
  } catch {
    return { source: 'failed', count: 0 };
  }
}

/**
 * Ensure an account has starter labels and quick messages once per workspace.
 * Runs silently in the background for non-Zalo channels (Facebook, Facebook Page, WhatsApp, Instagram).
 * Never overwrites existing labels/quick messages and skips in employee mode.
 */
export async function ensureAccountDefaults(accountId: string): Promise<void> {
  if (!accountId) return;
  if (useEmployeeStore.getState().mode === 'employee') return;
  if (isAccountDefaultsSeeded(accountId) || inFlight.has(accountId)) return;

  inFlight.add(accountId);
  try {
    let labelsOk = false;
    try {
      const labelsRes = await DataAccessor.getLocalLabels({ zaloId: accountId });
      if (!isReadFailure(labelsRes)) {
        labelsOk = true;
        if ((labelsRes?.labels?.length || 0) === 0) {
          const created = await createDefaultLabels(accountId);
          if (created > 0) {
            window.dispatchEvent(new CustomEvent('local-labels-changed', { detail: { zaloId: accountId } }));
          }
        }
      }
    } catch { /* non-fatal */ }

    const qmResult = await seedQuickMessagesForAccount(accountId);
    const qmOk = qmResult.source !== 'failed';

    if (labelsOk && qmOk) {
      markAccountDefaultsSeeded(accountId);
    }
  } finally {
    inFlight.delete(accountId);
  }
}
