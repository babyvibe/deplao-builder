/**
 * Command menus of the Telegram bots of this machine: the last read from Telegram, the bot workflows (they answer the
 * commands), and the unsaved edit of each bot, kept while the user looks at other pages.
 *
 * Saving writes the menu to Telegram first, then the answers to the menu workflow: when somebody else changed the menu in
 * the meantime nothing is written at all, and a new item never waits long for its answer (the second step is local).
 * Tested in src/__tests__/telegram/botMenuStore.test.ts.
 */
import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import ipc from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { applyMenuReplies, menuWorkflow, type BotWorkflow, type ReplyChanges } from '@/lib/workflow/botMenuWorkflow';
import {
  adoptBase, draftCommands, draftFrom, isDirty, menuChanged, rebase, replyChanges, type BotMenuDraft,
} from '@/lib/telegram/botMenuDraft';
import { menuSignature, privateList, type BotMenuSnapshot } from '../../../shared/telegram/botMenu';
import { tr } from '../../../shared/i18n';

export interface BotMenuEntry {
  /** null = never read on this machine. */
  snapshot: BotMenuSnapshot | null;
  loading: boolean;
  /** Why the last read failed ('' = it did not); the snapshot is then an older one. */
  error: string;
}

export type BotMenuSaveOutcome =
  | { status: 'saved' }
  /** Nothing written: the menu on Telegram is no longer the one the edit started from. */
  | { status: 'conflict'; snapshot: BotMenuSnapshot }
  | { status: 'failed'; error: string };

interface BotMenuState {
  menus: Record<string, BotMenuEntry>;
  /** Workflows of the Telegram Bot channel; null = not loaded yet. */
  workflows: BotWorkflow[] | null;
  drafts: Record<string, BotMenuDraft>;
  saving: Record<string, boolean>;

  /** Shows the kept copy at once, then reads Telegram again. */
  load: (accountId: string) => Promise<void>;
  /** The copy kept on this machine (as old as the last start of the bot); Telegram is not asked. */
  loadKept: (accountId: string) => Promise<void>;
  loadWorkflows: () => Promise<void>;
  /** Changes the unsaved edit (starts one when needed); an edit back to what is on Telegram is dropped. */
  edit: (accountId: string, change: (draft: BotMenuDraft) => BotMenuDraft) => void;
  discard: (accountId: string) => void;
  save: (accountId: string, options?: { force?: boolean; lockedWorkflowId?: string }) => Promise<BotMenuSaveOutcome>;
  /** The menu on Telegram is fine as it is, although another program changed it: stop reporting it. */
  acceptCurrent: (accountId: string) => Promise<void>;
  setWorkflowEnabled: (workflowId: string, enabled: boolean) => Promise<boolean>;
}

const EMPTY: BotMenuEntry = { snapshot: null, loading: false, error: '' };

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in record)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
};

/** "Menu @shop_bot"; a number when another workflow has that name already. */
function menuWorkflowName(accountId: string, workflows: readonly BotWorkflow[]): string {
  const account = useAccountStore.getState().accounts.find((acc) => acc.zalo_id === accountId);
  const bot = account?.username ? `@${account.username.replace(/^@/, '')}` : account?.full_name || accountId;
  const name = tr('Menu {{bot}}', { bot });
  const used = new Set(workflows.map((wf) => wf.name));
  let free = name;
  for (let n = 2; used.has(free); n += 1) free = `${name} (${n})`;
  return free;
}

async function fetchWorkflows(): Promise<BotWorkflow[]> {
  const res = await ipc.workflow?.list();
  if (!res?.success) throw new Error(res?.error || tr('Không đọc được danh sách workflow'));
  return (res.workflows as BotWorkflow[]).filter((wf) => wf.channel === 'telegram_bot');
}

/** Writes the answers into the menu workflow, read again right before. */
async function saveReplies(accountId: string, changes: ReplyChanges, lockedWorkflowId?: string): Promise<void> {
  if (!changes.set.length && !changes.rename.length && !changes.remove.length) return;
  const workflows = await fetchWorkflows();
  const current = menuWorkflow(workflows, accountId);
  if (current && current.id === lockedWorkflowId) return;
  const edit = applyMenuReplies(current, { accountId, workflowName: menuWorkflowName(accountId, workflows) }, changes, uuidv4);
  if (edit.action === 'none') return;
  const res = edit.action === 'delete' ? await ipc.workflow!.delete(edit.id) : await ipc.workflow!.save(edit.workflow);
  if (!res?.success) throw new Error(res?.error || tr('Không lưu được workflow'));
}

export const useBotMenuStore = create<BotMenuState>((set, get) => {
  const putMenu = (accountId: string, change: Partial<BotMenuEntry>) => set((state) => ({
    menus: { ...state.menus, [accountId]: { ...(state.menus[accountId] ?? EMPTY), ...change } },
  }));
  const putDraft = (accountId: string, draft: BotMenuDraft | null) => set((state) => ({
    drafts: draft && isDirty(draft) ? { ...state.drafts, [accountId]: draft } : without(state.drafts, accountId),
  }));
  /** A fresh read: shown, and taken over by a running edit when it is still the same menu. */
  const takeSnapshot = (accountId: string, snapshot: BotMenuSnapshot) => {
    putMenu(accountId, { snapshot, error: '' });
    const draft = get().drafts[accountId];
    if (draft) putDraft(accountId, rebase(draft, snapshot));
  };

  return {
    menus: {},
    workflows: null,
    drafts: {},
    saving: {},

    load: async (accountId) => {
      if (!accountId || get().menus[accountId]?.loading) return;
      putMenu(accountId, { loading: true });
      try {
        await get().loadKept(accountId);
        const res = await ipc.telegram?.getBotMenu({ accountId });
        if (res?.success && res.snapshot) takeSnapshot(accountId, res.snapshot);
        else putMenu(accountId, { error: res?.error || tr('Không đọc được menu của bot') });
      } catch (err: any) {
        putMenu(accountId, { error: err?.message || tr('Không đọc được menu của bot') });
      } finally {
        putMenu(accountId, { loading: false });
      }
    },

    loadKept: async (accountId) => {
      if (get().menus[accountId]?.snapshot) return;
      const kept = await ipc.telegram?.getBotMenu({ accountId, cached: true });
      // A read of Telegram can have come in meanwhile
      if (kept?.snapshot && !get().menus[accountId]?.snapshot) putMenu(accountId, { snapshot: kept.snapshot });
    },

    loadWorkflows: async () => {
      try {
        set({ workflows: await fetchWorkflows() });
      } catch {
        // The list stays as it was: rows then say what was known last
      }
    },

    edit: (accountId, change) => {
      const { drafts, menus } = get();
      const snapshot = menus[accountId]?.snapshot;
      const draft = drafts[accountId] ?? (snapshot ? draftFrom(snapshot) : null);
      if (draft) putDraft(accountId, change(draft));
    },

    discard: (accountId) => putDraft(accountId, null),

    save: async (accountId, { force, lockedWorkflowId } = {}) => {
      const draft = get().drafts[accountId];
      if (!draft || get().saving[accountId]) return { status: 'saved' };
      set((state) => ({ saving: { ...state.saving, [accountId]: true } }));
      const changes = replyChanges(draft);
      let written = false;
      try {
        if (menuChanged(draft)) {
          const res = await ipc.telegram!.saveBotMenu({
            accountId, base: menuSignature(draft.base), force, commands: draftCommands(draft), button: draft.button, clear: draft.clear,
          });
          if (res?.snapshot) putMenu(accountId, { snapshot: res.snapshot, error: '' });
          if (res?.conflict && res.snapshot) return { status: 'conflict', snapshot: res.snapshot };
          // Written (or in part): what is on Telegram now is no longer an edit
          if (res?.snapshot) putDraft(accountId, adoptBase(draft, res.snapshot));
          if (!res?.success) return { status: 'failed', error: res?.error || tr('Không cập nhật được menu') };
          written = true;
        }
        await saveReplies(accountId, changes, lockedWorkflowId);
        putDraft(accountId, null);
        await get().loadWorkflows();
        return { status: 'saved' };
      } catch (err: any) {
        const reason = err?.message || tr('Lỗi không rõ');
        return {
          status: 'failed',
          error: written ? tr('Menu đã lên Telegram, còn câu trả lời chưa lưu được: {{reason}}', { reason }) : reason,
        };
      } finally {
        set((state) => ({ saving: without(state.saving, accountId) }));
      }
    },

    acceptCurrent: async (accountId) => {
      const snapshot = get().menus[accountId]?.snapshot;
      if (!snapshot) return;
      const res = await ipc.telegram?.saveBotMenu({
        accountId, base: menuSignature(snapshot), commands: privateList(snapshot.lists)?.commands ?? [], button: snapshot.button,
      });
      if (res?.snapshot) takeSnapshot(accountId, res.snapshot);
    },

    setWorkflowEnabled: async (workflowId, enabled) => {
      const res = await ipc.workflow?.toggle(workflowId, enabled);
      await get().loadWorkflows();
      return !!res?.success;
    },
  };
});
