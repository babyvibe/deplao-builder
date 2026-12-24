/**
 * Menu of one Telegram bot for the screens that edit it (Settings → Accounts, the menu dialog): reads Telegram and the bot
 * workflows when it opens, follows workflow changes made elsewhere, and carries the save with everything that can stop it
 * (the web page of the Menu button, a menu changed by another program meanwhile, no network).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { useAccountStore, type AccountInfo } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useBotMenuStore } from '@/store/telegram/botMenuStore';
import type { OpenBotWorkflow } from '@/store/telegram/botMenuDialogStore';
import { draftFrom, menuChanged, takeCurrent, type BotMenuDraft } from '@/lib/telegram/botMenuDraft';
import type { BotWorkflow } from '@/lib/workflow/botMenuWorkflow';
import { menuButtonProblems, type BotMenuSnapshot } from '../../../shared/telegram/botMenu';
import { tr } from '../../../shared/i18n';

/** Several workflows changed at once (bulk copy, sync) → one read. */
const WORKFLOW_RELOAD_MS = 300;

/** The saved workflows with the one open in the editor as it is on screen, so a step just added there counts already. */
function withOpen(saved: BotWorkflow[], open: OpenBotWorkflow): BotWorkflow[] {
  if (saved.some((wf) => wf.id === open.id)) return saved.map((wf) => (wf.id === open.id ? { ...wf, ...open } : wf));
  // Only just moved to the Telegram Bot channel, not saved yet
  return [...saved, { name: tr('Workflow đang mở'), enabled: true, channel: 'telegram_bot', createdAt: 0, updatedAt: 0, ...open }];
}

export type ButtonErrors = ReturnType<typeof menuButtonProblems>;

export interface BotMenuEditing {
  accountId: string;
  account: AccountInfo | null;
  /** "@shop_bot", else the name of the bot. */
  botName: string;
  /** null = never read. */
  snapshot: BotMenuSnapshot | null;
  /** The unsaved edit, else the menu as it is on Telegram. */
  draft: BotMenuDraft | null;
  dirty: boolean;
  reading: boolean;
  /** Why Telegram could not be read ('' = it was); `snapshot` is an older read then. */
  readError: string;
  reload: () => void;
  /** Workflows of the bots, the one open in the editor as it is on screen; null = not loaded yet. */
  workflows: BotWorkflow[] | null;
  /** The workflow open in the editor behind this one. */
  lockedWorkflowId: string | undefined;
  edit: (change: (draft: BotMenuDraft) => BotMenuDraft) => void;
  discard: () => void;
  /** Grows with each discard: what the fields remember of an edit goes with it. */
  discards: number;
  saving: boolean;
  saveError: string;
  save: () => void;
  /** The menu another program wrote while this edit was open: the user picks one, null = nothing to decide. */
  conflict: BotMenuSnapshot | null;
  answerConflict: (keep: 'mine' | 'telegram' | 'later') => void;
  /** Field ids and errors of the Menu button. */
  buttonFieldId: (field: keyof ButtonErrors) => string;
  buttonErrors: ButtonErrors;
  setButtonErrors: (errors: ButtonErrors) => void;
}

export function useBotMenu(accountId: string, { deferMs = 0, openWorkflow, onSaved }: {
  /** Wait before the first read: moving fast through the accounts only reads the bot that stays open. */
  deferMs?: number;
  openWorkflow?: OpenBotWorkflow;
  onSaved?: () => void;
} = {}): BotMenuEditing {
  const entry = useBotMenuStore((s) => s.menus[accountId]);
  const edited = useBotMenuStore((s) => s.drafts[accountId]);
  const savedWorkflows = useBotMenuStore((s) => s.workflows);
  const saving = useBotMenuStore((s) => !!s.saving[accountId]);
  const account = useAccountStore((s) => s.accounts.find((acc) => acc.zalo_id === accountId) ?? null);
  const showNotification = useAppStore((s) => s.showNotification);
  const store = useBotMenuStore.getState();

  const fieldId = useId();
  const [saveError, setSaveError] = useState('');
  const [discards, setDiscards] = useState(0);
  const [conflict, setConflict] = useState<BotMenuSnapshot | null>(null);
  const [buttonErrors, setButtonErrors] = useState<ButtonErrors>({});
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useEffect(() => {
    const { load, loadWorkflows } = useBotMenuStore.getState();
    const read = () => { void load(accountId); void loadWorkflows(); };
    setSaveError('');
    setConflict(null);
    setButtonErrors({});
    if (!deferMs) { read(); return undefined; }
    const timer = window.setTimeout(read, deferMs);
    return () => window.clearTimeout(timer);
  }, [accountId, deferMs]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = ipc.on?.('workflow:changed', () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void useBotMenuStore.getState().loadWorkflows(); }, WORKFLOW_RELOAD_MS);
    });
    return () => { if (timer) clearTimeout(timer); off?.(); };
  }, []);

  const snapshot = entry?.snapshot ?? null;
  const draft = useMemo(() => edited ?? (snapshot ? draftFrom(snapshot) : null), [edited, snapshot]);
  const workflows = useMemo(() => (savedWorkflows && openWorkflow ? withOpen(savedWorkflows, openWorkflow) : savedWorkflows),
    [savedWorkflows, openWorkflow]);
  const botName = account?.username ? `@${account.username.replace(/^@/, '')}` : account?.full_name || accountId;
  const lockedWorkflowId = openWorkflow?.id;
  const buttonFieldId = useCallback((field: keyof ButtonErrors) => `${fieldId}-${field}`, [fieldId]);

  const write = async (force: boolean) => {
    if (!edited) return;
    const problems = menuButtonProblems(edited.button);
    setButtonErrors(problems);
    const wrong = problems.text ? 'text' : problems.url ? 'url' : null;
    if (wrong) { document.getElementById(buttonFieldId(wrong))?.focus(); return; }
    const menuToo = menuChanged(edited);
    setSaveError('');
    const outcome = await store.save(accountId, { force, lockedWorkflowId });
    if (outcome.status === 'conflict') { setConflict(outcome.snapshot); return; }
    if (outcome.status === 'failed') { setSaveError(outcome.error); return; }
    showNotification(menuToo
      ? tr('Đã cập nhật menu của {{bot}}. Khách đang mở chat với bot có thể thấy chậm vài phút.', { bot: botName })
      : tr('Đã lưu câu trả lời của {{bot}}', { bot: botName }), 'success');
    onSavedRef.current?.();
  };

  return {
    accountId, account, botName, snapshot, draft, dirty: !!edited,
    reading: !!entry?.loading, readError: entry?.error ?? '',
    reload: () => { void store.load(accountId); void store.loadWorkflows(); },
    workflows, lockedWorkflowId,
    edit: (change) => { setSaveError(''); store.edit(accountId, change); },
    discard: () => { setSaveError(''); setButtonErrors({}); setDiscards((count) => count + 1); store.discard(accountId); },
    discards,
    saving, saveError,
    save: () => { void write(false); },
    conflict,
    answerConflict: (keep) => {
      const now = conflict;
      setConflict(null);
      if (!now || keep === 'later') return;
      if (keep === 'mine') { void write(true); return; }
      store.edit(accountId, (current) => takeCurrent(current, now));
      // Decided here: the page does not ask about the same change again
      void store.acceptCurrent(accountId);
    },
    buttonFieldId, buttonErrors, setButtonErrors,
  };
}
