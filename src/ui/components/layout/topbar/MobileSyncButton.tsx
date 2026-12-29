/**
 * Zalo part of the top bar's single "Tải tin nhắn cũ" button (HistorySyncButton draws the button through `renderButton`):
 * "Đồng bộ tin nhắn từ điện thoại" (sync messages from the phone) with its modal, the red state + reminder card after a Zalo
 * account was offline, and the progress of every Zalo sync (always mounted, so no event is missed while on another
 * account). The account picker of the modal lists every account with old messages to load: picking another channel hands
 * over to HistorySyncDialog.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ipc, { MobileSyncMethod, MobileSyncStage, MobileSyncStatus } from '@/lib/ipc';
import { DataAccessor } from '@/lib/data/DataAccessor';
import { useAppStore } from '@/store/app/appStore';
import { useShallow } from 'zustand/react/shallow';
import { AccountInfo, useAccountStore } from '@/store/accounts/accountStore';
import { isMessageWindowDetached, useChatStore } from '@/store/chat/chatStore';
import { Spinner } from '@/components/common/PageLoading';
import { InfoIcon, SmartphoneIcon } from '@/components/common/icons';
import AccountSelect from '@/components/common/accounts/AccountSelect';
import { isSyncableAccount } from '@/lib/chat/history/historySyncUi';
import { useHistorySyncStore } from '@/store/chat/historySyncStore';
import { isZalo } from '@/lib/channels/channelHelper';
import { markFeatureSeen, useFeatureSeen } from '@/lib/app/settingsSeenTabs';
import {
  type RangePreset, type SyncRange, SyncRangePicker, WEEK_DAYS, describeRange, resolveRange, startOfDaysAgo, toDateInput,
} from '@/components/common/inputs/SyncRangePicker';
import { offlineWindow, reminderAccountId, withOfflineGap } from '@/lib/zalo/offlineReminder';
import { withAnsweredStatus } from '@/lib/zalo/phoneSyncStatus';
import { offlineSyncRange, type ZaloOfflineGap } from '../../../../shared/zalo/zaloOfflineGap';
import ZaloOfflineReminderCard from './ZaloOfflineReminderCard';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Dialog, FormField } from '@/components/ui';

const ACTIVE_STAGES: MobileSyncStage[] = [
  'requesting', 'waiting_confirm', 'waiting_backup', 'mobile_idle',
  'downloading', 'decrypting', 'resolving_ids', 'importing',
];

const STEPS: Array<{ label: string; stages: MobileSyncStage[] }> = [
  { label: tr('Xác nhận trên điện thoại'), stages: ['requesting', 'waiting_confirm'] },
  { label: tr('Điện thoại chuẩn bị dữ liệu'), stages: ['waiting_backup', 'mobile_idle'] },
  { label: tr('Tải dữ liệu về máy'), stages: ['downloading'] },
  { label: tr('Giải mã'), stages: ['decrypting'] },
  { label: tr('Ghép tin nhắn vào hội thoại'), stages: ['resolving_ids', 'importing'] },
];

const PROGRESS_STAGES: MobileSyncStage[] = ['downloading', 'decrypting', 'importing'];

/** How the phone sends the messages: Zalo Web's current sync (default; main goes on with the other one when it cannot work) or the older backup upload. */
const METHODS: Array<{ id: MobileSyncMethod; label: string; hint: string; device: string }> = [
  { id: 'v2', label: tr('Cách mới'), hint: tr('Như Zalo Web: điện thoại gửi tin của từng hội thoại trong khoảng đã chọn. Không chạy được thì Deplao tự chuyển sang Cách cũ.'), device: 'Chrome - Windows' },
  { id: 'backup', label: tr('Cách cũ'), hint: tr('Điện thoại tạo bản sao lưu tin nhắn rồi gửi sang. Dùng khi cách mới không chạy.'), device: 'Web' },
];
const METHOD_STORAGE_KEY = 'deplao:mobile-sync-method';

function savedMethod(): MobileSyncMethod {
  try { return localStorage.getItem(METHOD_STORAGE_KEY) === 'backup' ? 'backup' : 'v2'; } catch { return 'v2'; }
}

const isActive = (status?: MobileSyncStatus | null) => !!status && ACTIVE_STAGES.includes(status.stage);
const stepIndexOf = (stage?: MobileSyncStage) => STEPS.findIndex(step => stage && step.stages.includes(stage));
const isZaloAccount = (acc?: AccountInfo) => !!acc && isZalo(acc.channel);

/** Reload the conversation list + the open conversation after the import finishes. */
async function reloadConversations(zaloId: string) {
  const conversations = await DataAccessor.getConversations(zaloId, 500, 0);
  if (conversations?.items) useChatStore.getState().setContacts(zaloId, conversations.items);

  const chatState = useChatStore.getState();
  const threadId = chatState.activeThreadId;
  if (!threadId || useAccountStore.getState().activeAccountId !== zaloId) return;
  // A slice that does not reach the newest message (opened at the first unread one, a jump) reads them as the user scrolls down
  if (isMessageWindowDetached(zaloId, threadId)) return;
  const res = await DataAccessor.getMessages({ zaloId, threadId, limit: 50, offset: 0 });
  const messages = res?.messages ?? res?.items ?? [];
  const latest = useChatStore.getState();
  if (latest.activeThreadId === threadId && useAccountStore.getState().activeAccountId === zaloId && !isMessageWindowDetached(zaloId, threadId)) {
    latest.setMessages(zaloId, threadId, [...messages].reverse());
  }
}

/** What the Zalo sync tells the shared top bar button (null: no Zalo account to sync in this view). */
export interface ZaloSyncButtonState {
  /** Zalo account the sync is for (the open one, one that missed messages, or the merged inbox's pick). */
  targetId: string;
  /** The modal is open. */
  open: boolean;
  /** A Zalo account of this view is syncing. */
  running: boolean;
  /** The target missed messages while offline (red button). */
  missed: boolean;
  /** The phone sync was never opened (red dot). */
  featureUnseen: boolean;
  /** Tooltip for the Zalo state. */
  title: string;
  openModal: (zaloId: string | null) => void;
}

export default function MobileSyncButton({ renderButton }: { renderButton: (state: ZaloSyncButtonState | null) => React.ReactNode }) {
  const { showNotification, mergedInboxMode, mergedInboxAccounts, mergedInboxFilterAccount } = useAppStore(useShallow(s => ({
    showNotification: s.showNotification, mergedInboxMode: s.mergedInboxMode,
    mergedInboxAccounts: s.mergedInboxAccounts, mergedInboxFilterAccount: s.mergedInboxFilterAccount,
  })));
  const { activeAccountId, accounts } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId, accounts: s.accounts,
  })));
  const [open, setOpen] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, MobileSyncStatus>>({});
  const [busy, setBusy] = useState(false);
  /** Merged inbox mode: the accounts the user picks in the modal. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  /** Sync time range: defaults to the last 1 week. */
  const [rangePreset, setRangePreset] = useState<RangePreset>('week');
  const [customFrom, setCustomFrom] = useState(() => toDateInput(startOfDaysAgo(WEEK_DAYS)));
  const [customTo, setCustomTo] = useState(() => toDateInput(new Date()));
  const [method, setMethodState] = useState<MobileSyncMethod>(savedMethod);
  const setMethod = useCallback((next: MobileSyncMethod) => {
    setMethodState(next);
    try { localStorage.setItem(METHOD_STORAGE_KEY, next); } catch { /* private mode: keep it for this window only */ }
  }, []);
  /** Stretches each Zalo account was offline (services/zalo/zaloOfflineGaps): the button stays red until they are synced. */
  const [gaps, setGaps] = useState<Record<string, ZaloOfflineGap>>({});
  /** The stretch end each account's card was closed at ("Để sau"): being offline again shows the card again. */
  const [hiddenUntil, setHiddenUntil] = useState<Record<string, number>>({});
  /** The account the open modal is for (the card's account, or the button's when it was clicked). */
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  /** "Lúc offline" range of the account the modal opened for, kept while it stays open (the finished sync closes the stretch). */
  const [modalOffline, setModalOffline] = useState<{ zaloId: string; range: SyncRange } | null>(null);
  // The last step that was running before the error / cancel, so the right step is marked on the stepper.
  const lastStepRef = useRef<Record<string, number>>({});
  const openRef = useRef(open);
  openRef.current = open;
  // New feature: red dot on the button until the user opens the modal for the first time.
  const featureSeen = useFeatureSeen('mobileSync');
  useEffect(() => {
    if (open) markFeatureSeen('mobileSync');
  }, [open]);

  // Merged inbox: there is no single clearly open account → let the user pick among the merged Zalo accounts.
  const mergedZaloAccounts = useMemo(() => {
    if (!mergedInboxMode) return [];
    const inMerged = new Set(mergedInboxAccounts);
    return accounts.filter(a => isZaloAccount(a) && (inMerged.size === 0 || inMerged.has(a.zalo_id)));
  }, [mergedInboxMode, mergedInboxAccounts, accounts]);

  const zaloIds = useMemo(() => accounts.filter(isZaloAccount).map(a => a.zalo_id), [accounts]);
  const gapIds = useMemo(() => zaloIds.filter(id => !!gaps[id]), [zaloIds, gaps]);

  const defaultTargetId = useMemo(() => {
    if (!mergedInboxMode) {
      // Another channel's page is open: the button still shows for a Zalo account that missed messages while offline
      const active = accounts.find(a => a.zalo_id === activeAccountId);
      return isZaloAccount(active) ? activeAccountId : (gapIds[0] ?? activeAccountId);
    }
    const ids = mergedZaloAccounts.map(a => a.zalo_id);
    const has = (id?: string | null): id is string => !!id && ids.includes(id);
    if (has(pickedId)) return pickedId;
    // Priority: the account that is mid-sync, then one that missed messages while offline, then the account being filtered,
    // then the account with an open conversation.
    const runningId = ids.find(id => isActive(statuses[id]));
    if (runningId) return runningId;
    const missedId = [mergedInboxFilterAccount, activeAccountId, ...ids].find(id => has(id) && !!gaps[id]);
    if (missedId) return missedId;
    if (has(mergedInboxFilterAccount)) return mergedInboxFilterAccount;
    if (has(activeAccountId)) return activeAccountId;
    return ids[0] ?? gapIds[0] ?? null;
  }, [mergedInboxMode, accounts, gapIds, gaps, mergedZaloAccounts, pickedId, statuses, mergedInboxFilterAccount, activeAccountId]);
  const targetId = open && pinnedId && zaloIds.includes(pinnedId) ? pinnedId : defaultTargetId;

  // Picker of the modal: every account with old messages to load (another channel opens its own dialog)
  const pickerAccounts = useMemo(() => accounts.filter(isSyncableAccount), [accounts]);

  const status = targetId ? statuses[targetId] : undefined;
  const account = accounts.find(a => a.zalo_id === targetId);
  // Topbar button: merged inbox → lit up when ANY merged account is syncing.
  const runningAccount = mergedInboxMode
    ? mergedZaloAccounts.find(a => isActive(statuses[a.zalo_id]))
    : (isActive(status) ? account : undefined);

  useEffect(() => {
    if (!ipc.on) return;
    return ipc.on('event:mobileSync', (data: MobileSyncStatus) => {
      if (!data?.zaloId) return;
      const stepIdx = stepIndexOf(data.stage);
      if (stepIdx >= 0) lastStepRef.current[data.zaloId] = stepIdx;
      setStatuses(prev => ({ ...prev, [data.zaloId]: data }));

      if (data.stage === 'completed') {
        void reloadConversations(data.zaloId).catch(() => {});
        if (!openRef.current) showNotification(data.message || tr('Đã đồng bộ tin nhắn từ điện thoại'), 'success');
      } else if (data.stage === 'failed' && !openRef.current) {
        showNotification(data.error || tr('Đồng bộ tin nhắn từ điện thoại thất bại'), 'error');
      }
    });
  }, [showNotification]);

  // Offline stretches: the ones main already knows (reported before this window listened), then every change
  useEffect(() => {
    if (!ipc.on) return;
    let cancelled = false;
    const fromEvents = new Set<string>();
    ipc.mobileSync?.getOfflineGaps?.()
      .then(res => {
        if (cancelled || !res?.gaps?.length) return;
        setGaps(prev => res.gaps.reduce<Record<string, ZaloOfflineGap>>(
          (acc, item) => (fromEvents.has(item.zaloId) ? acc : withOfflineGap(acc, item.zaloId, item)), prev));
      })
      .catch(() => {});
    const off = ipc.on('event:zaloOfflineGap', (data: { zaloId?: string; gap?: ZaloOfflineGap | null }) => {
      if (!data?.zaloId) return;
      const zaloId = String(data.zaloId);
      fromEvents.add(zaloId);
      setGaps(prev => withOfflineGap(prev, zaloId, data.gap));
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  // Closing the modal forgets which account it was for
  useEffect(() => {
    if (open) return;
    setPinnedId(null);
    setModalOffline(null);
  }, [open]);

  const targetGap = targetId ? gaps[targetId] : undefined;
  // Opening for an account that missed messages: "Lúc offline" picked (kept after the sync closes the stretch)
  useEffect(() => {
    if (!open || !targetId || !targetGap) return;
    setModalOffline({ zaloId: targetId, range: offlineSyncRange(targetGap) });
    setRangePreset('offline');
  }, [open, targetId, targetGap?.since]);
  const offlineRange = modalOffline && modalOffline.zaloId === targetId ? modalOffline.range : null;
  // "Lúc offline" only exists for the account it was made for
  useEffect(() => {
    if (rangePreset === 'offline' && !offlineRange) setRangePreset('week');
  }, [rangePreset, offlineRange]);

  const openModal = useCallback((zaloId: string | null) => {
    setPinnedId(zaloId);
    // Seen: its card does not come back for this stretch
    const gap = zaloId ? gaps[zaloId] : undefined;
    if (zaloId && gap) setHiddenUntil(prev => ({ ...prev, [zaloId]: gap.until }));
    setOpen(true);
  }, [gaps]);

  // The shared dialog picked a Zalo account: open the phone sync for it
  const zaloRequest = useHistorySyncStore(s => s.zaloRequest);
  const handledRequestRef = useRef(0);
  useEffect(() => {
    if (!zaloRequest || zaloRequest.seq === handledRequestRef.current) return;
    handledRequestRef.current = zaloRequest.seq;
    if (zaloIds.includes(zaloRequest.accountId)) openModal(zaloRequest.accountId);
  }, [zaloRequest, zaloIds, openModal]);

  /** Picker of the modal: a Zalo account switches the modal, another channel opens its range download dialog. */
  const handlePickAccount = useCallback((id: string | null) => {
    if (!id) return;
    if (isZaloAccount(accounts.find(a => a.zalo_id === id))) {
      setPickedId(id);
      setPinnedId(id);
      return;
    }
    setOpen(false);
    useHistorySyncStore.getState().openDialog(id);
  }, [accounts]);

  /** "Để sau" / ✕ on the card: no card until an account is offline again; the red button stays. */
  const hideReminders = useCallback(() => {
    setHiddenUntil(prev => {
      const next = { ...prev };
      for (const [id, gap] of Object.entries(gaps)) next[id] = gap.until;
      return next;
    });
  }, [gaps]);

  /** "Bỏ qua" in the modal: no reminder for this stretch. */
  const handleDismissGap = useCallback(async () => {
    if (!targetId) return;
    const zaloId = targetId;
    setGaps(prev => withOfflineGap(prev, zaloId, null));
    setModalOffline(null);
    setRangePreset('week');
    await ipc.mobileSync?.dismissOfflineGap?.(zaloId).catch(() => null);
  }, [targetId]);

  // Opening the modal / switching account → fetch the latest session state (if any) of the selected account.
  useEffect(() => {
    if (!open || !targetId || !ipc.mobileSync) return;
    let cancelled = false;
    ipc.mobileSync.getStatus(targetId)
      .then(res => {
        if (cancelled || !res?.status) return;
        setStatuses(prev => (prev[targetId] ? prev : { ...prev, [targetId]: res.status as MobileSyncStatus }));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, targetId]);

  const handleStart = useCallback(async () => {
    if (!targetId || !ipc.mobileSync || busy) return;
    const { range, error } = resolveRange(rangePreset, customFrom, customTo, offlineRange);
    if (!range) {
      showNotification(error || tr('Khoảng thời gian không hợp lệ'), 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await ipc.mobileSync.start(targetId, { ...range, method });
      if (res?.status) setStatuses(prev => withAnsweredStatus(prev, targetId, res.status as MobileSyncStatus));
      if (!res?.success && !res?.status) showNotification(res?.error || tr('Không thể bắt đầu đồng bộ'), 'error');
    } catch (e: any) {
      showNotification(tr('Lỗi: {{v1}}', { v1: (e?.message || tr('Không thể bắt đầu đồng bộ')) }), 'error');
    } finally {
      setBusy(false);
    }
  }, [targetId, busy, rangePreset, customFrom, customTo, offlineRange, method, showNotification]);

  const handleCancel = useCallback(async () => {
    if (!targetId || !ipc.mobileSync) return;
    const res = await ipc.mobileSync.cancel(targetId).catch(() => null);
    if (res?.status) setStatuses(prev => withAnsweredStatus(prev, targetId, res.status as MobileSyncStatus));
  }, [targetId]);

  // Always mounted so no event is missed while on another account; without a Zalo account to sync the shared button decides alone.
  if (!targetId || !isZaloAccount(account)) return <>{renderButton(null)}</>;
  const running = isActive(status);
  const showAccountPicker = pickerAccounts.length > 1;

  const currentStep = status
    ? (status.stage === 'completed' ? STEPS.length : (stepIndexOf(status.stage) >= 0 ? stepIndexOf(status.stage) : lastStepRef.current[targetId] ?? 0))
    : -1;
  const stopped = status?.stage === 'failed' || status?.stage === 'cancelled';
  const showProgress = !!status && PROGRESS_STAGES.includes(status.stage);
  const stats = status?.stats;
  const rangeInvalid = !resolveRange(rangePreset, customFrom, customTo, offlineRange).range;
  // Red button: the account it syncs missed messages while offline
  const missed = !!targetGap && !runningAccount;
  // Card: not while the modal is open, nor for an account already syncing (its end closes the stretch or brings the card back)
  const reminderId = open ? null : reminderAccountId([targetId, ...gapIds].filter(id => !isActive(statuses[id])), gaps, hiddenUntil);
  const reminderGap = reminderId ? gaps[reminderId] : undefined;
  const reminderAccount = reminderId ? accounts.find(a => a.zalo_id === reminderId) : undefined;

  return (
    <>
      <div className="relative">
        {renderButton({
          targetId,
          open,
          running: !!runningAccount,
          missed,
          featureUnseen: !featureSeen,
          title: runningAccount
            ? tr('Đang đồng bộ từ điện thoại{{v1}}: {{v2}}', { v1: mergedInboxMode ? ` (${runningAccount.full_name || runningAccount.zalo_id})` : '', v2: statuses[runningAccount.zalo_id]?.message || '' })
            : missed && targetGap
              ? tr('{{name}} offline từ {{from}} đến {{to}}. Bấm để đồng bộ tin bị lỡ.', { name: account?.full_name || account?.display_name || targetId || '', ...offlineWindow(targetGap) })
              : tr('Đồng bộ tin nhắn từ điện thoại'),
          openModal,
        })}
        {reminderId && reminderGap && (
          <ZaloOfflineReminderCard
            name={reminderAccount?.full_name || reminderAccount?.display_name || reminderId}
            gap={reminderGap}
            onSync={() => openModal(reminderId)}
            onLater={hideReminders}
          />
        )}
      </div>

      {open && (
        <Dialog open onOpenChange={setOpen} size="sm">
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Header */}
            <div className="px-6 pt-6 pb-4 flex flex-shrink-0 items-start gap-4">
              <div className="w-12 h-12 rounded-full bg-blue-500/15 flex items-center justify-center flex-shrink-0 text-blue-400">
                <SmartphoneIcon className="w-6 h-6" />
              </div>
              <div className="flex-1 min-w-0 pt-0.5">
                <h3 className="text-foreground font-semibold text-base leading-snug">{tr('Đồng bộ tin nhắn từ điện thoại')}</h3>
                {showAccountPicker ? (
                  <FormField label={tr('Tài khoản')} className="mt-2">
                    <AccountSelect
                      accounts={pickerAccounts}
                      value={targetId}
                      onChange={handlePickAccount}
                      triggerClassName="w-full"
                      aria-label={tr('Tài khoản')}
                    />
                  </FormField>
                ) : (
                  <p className="text-muted-foreground text-xs mt-0.5 truncate">{account?.full_name || targetId}</p>
                )}
                {status?.range && status.stage !== 'idle' && (
                  <p className="text-subtle-foreground text-11 mt-1 truncate">{trx('Khoảng thời gian: {{v1}}', { v1: describeRange(status.range) })}</p>
                )}
              </div>
            </div>

            {/* Only the middle scrolls: after a sync the steps, totals and the range picker outgrow a short window,
                the header and the buttons stay in view */}
            <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 space-y-4">
              {targetGap && !running && (
                <div className="flex items-start gap-2 rounded-xl bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
                  <span className="flex-1 leading-relaxed">{tr('Offline từ {{from}} đến {{to}}, có thể đã lỡ tin nhắn.', offlineWindow(targetGap))}</span>
                  <button
                    type="button"
                    onClick={handleDismissGap}
                    title={tr('Không nhắc lần offline này nữa')}
                    className="flex-shrink-0 font-semibold text-red-300 opacity-80 hover:opacity-100 hover:underline"
                  >
                    {tr('Bỏ qua')}
                  </button>
                </div>
              )}
              {!status || (status.stage === 'idle') ? (
                <div className="text-sm text-foreground/80 space-y-2 leading-relaxed">
                  <p>{tr('Lấy tin nhắn trên Zalo điện thoại trong khoảng thời gian bạn chọn và ghép vào đúng các hội thoại trên Deplao.')}</p>
                  <ol className="list-decimal list-inside text-muted-foreground space-y-1">
                    <li>{trx('Bấm <0>Bắt đầu đồng bộ</0>.', { 0: <span className="text-foreground" /> })}</li>
                    <li>{trx('Mở Zalo trên điện thoại, chọn <0>Đồng ý</0> ở yêu cầu đồng bộ tin nhắn (thiết bị “{{v1}}”).', { 0: <span className="text-foreground" />, v1: METHODS.find(m => m.id === method)?.device || 'Web' })}</li>
                    <li>{tr('Giữ Zalo mở trên điện thoại tới khi tải xong. Tin đã có sẽ được bỏ qua nên có thể đồng bộ lại nhiều lần.')}</li>
                  </ol>
                </div>
              ) : (
                <>
                  <ul className="space-y-2">
                    {STEPS.map((step, idx) => {
                      const done = idx < currentStep;
                      const active = idx === currentStep && running;
                      const failedHere = stopped && idx === currentStep;
                      return (
                        <li key={step.label} className="flex items-center gap-3 text-sm">
                          <span className={`w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0 text-11 font-bold ${
                            done ? 'bg-green-500/20 text-green-400'
                              : failedHere ? 'bg-red-500/20 text-red-400'
                                : active ? 'bg-blue-500/20 text-blue-400'
                                  : 'bg-muted text-subtle-foreground'}`}
                          >
                            {done ? '✓' : failedHere ? '✕' : active ? <Spinner size={2.5} /> : idx + 1}
                          </span>
                          <span className={done ? 'text-foreground/80' : active ? 'text-foreground' : failedHere ? 'text-red-300' : 'text-subtle-foreground'}>
                            {step.label}
                          </span>
                        </li>
                      );
                    })}
                  </ul>

                  {status.note && (
                    <div className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs leading-relaxed text-foreground/80">
                      <InfoIcon className="mt-0.5 size-3.5 flex-shrink-0 text-primary" />
                      <span className="min-w-0 flex-1">{status.note}</span>
                    </div>
                  )}

                  <div className={`rounded-xl px-3.5 py-2.5 text-sm font-semibold text-center ${
                    status.stage === 'failed' ? 'bg-red-500/10 text-red-300 border border-red-500/30'
                      : status.stage === 'completed' ? 'bg-green-500/10 text-green-300 border border-green-500/30'
                        : status.stage === 'mobile_idle' ? 'bg-yellow-500/10 text-yellow-300 border border-yellow-500/30'
                          : 'bg-background/60 text-foreground/80 border border-border'}`}
                  >
                    {status.error || status.message}
                  </div>

                  {showProgress && (
                    <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
                      <div className="h-full bg-blue-500 transition-[width] duration-300" style={{ width: `${status.progress || 0}%` }} />
                    </div>
                  )}

                  {stats && (status.stage === 'completed' || stopped) && (
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-lg bg-card border border-border px-3 py-2">
                        <div className="text-subtle-foreground">{tr('Tin nhắn mới')}</div>
                        <div className="text-foreground font-semibold text-sm">{stats.messagesImported.toLocaleString(appLocale())}</div>
                      </div>
                      <div className="rounded-lg bg-card border border-border px-3 py-2">
                        <div className="text-subtle-foreground">{tr('Hội thoại')}</div>
                        <div className="text-foreground font-semibold text-sm">
                          {stats.conversationsResolved.toLocaleString(appLocale())}
                          <span className="text-subtle-foreground font-normal">/{stats.conversations.toLocaleString(appLocale())}</span>
                        </div>
                      </div>
                      {(stats.messagesSkipped > 0 || stats.conversationsUnresolved > 0) && (
                        <div className="col-span-2 text-subtle-foreground leading-relaxed">
                          {trx('Bỏ qua {{v1}} tin đã có hoặc không hỗ trợ', { v1: stats.messagesSkipped.toLocaleString(appLocale()) })}
                          {stats.conversationsUnresolved > 0 && tr(', {{conversationsUnresolved}} hội thoại không còn truy cập được (đã xoá/rời nhóm)', { conversationsUnresolved: stats.conversationsUnresolved })}.
                        </div>
                      )}
                      {(stats.conversationsFailed ?? 0) > 0 && (
                        <div className="col-span-2 text-subtle-foreground leading-relaxed">
                          {tr('Điện thoại không gửi được {{count}} hội thoại, bấm Đồng bộ lại để thử tiếp.', { count: stats.conversationsFailed ?? 0 })}
                        </div>
                      )}
                      {(stats.messagesOutOfRange ?? 0) > 0 && (
                        <div className="col-span-2 text-subtle-foreground leading-relaxed">
                          {trx('{{v1}} tin ngoài khoảng thời gian đã chọn không được tải.', { v1: (stats.messagesOutOfRange ?? 0).toLocaleString(appLocale()) })}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* Pick the time range before syncing / re-syncing */}
              {!running && (
                <div className={status && status.stage !== 'idle' ? 'pt-3 border-t border-border/60' : ''}>
                  <SyncRangePicker
                    preset={rangePreset}
                    from={customFrom}
                    to={customTo}
                    onPreset={setRangePreset}
                    onFrom={setCustomFrom}
                    onTo={setCustomTo}
                    allHint={tr('Toàn bộ lịch sử trên điện thoại — có thể mất nhiều thời gian với tài khoản nhiều tin nhắn.')}
                    offline={offlineRange}
                  />
                  <div className="space-y-2 mt-3">
                    <p className="text-xs font-medium text-foreground/80">{tr('Cách đồng bộ')}</p>
                    <div className="flex gap-1.5">
                      {METHODS.map(option => (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => setMethod(option.id)}
                          className={`flex-1 px-2.5 py-1.5 text-xs rounded-lg transition-colors ${
                            method === option.id ? 'bg-blue-600 text-white' : 'bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted'
                          } press`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-11 leading-relaxed text-subtle-foreground">{METHODS.find(m => m.id === method)?.hint}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex flex-shrink-0 items-center justify-end gap-2 px-6 py-4 border-t border-border/60">
              <button
                onClick={() => setOpen(false)}
                className="px-4 py-2 rounded-xl text-sm font-medium text-foreground/80 hover:text-foreground hover:bg-muted transition-colors press"
                title={running ? tr('Đồng bộ vẫn tiếp tục chạy nền') : undefined}
              >
                {running ? tr('Ẩn') : tr('Đóng')}
              </button>
              {running ? (
                <button
                  onClick={handleCancel}
                  className="px-5 py-2 rounded-xl text-sm font-semibold transition-colors bg-red-600 hover:bg-red-700 text-white press"
                >
                  {tr('Huỷ đồng bộ')}
                </button>
              ) : (
                <button
                  onClick={handleStart}
                  disabled={busy || rangeInvalid}
                  className="px-5 py-2 rounded-xl text-sm font-semibold transition-colors bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 flex items-center gap-2 press"
                >
                  {busy && <Spinner size={3} />}
                  {status && status.stage !== 'idle' ? tr('Đồng bộ lại') : tr('Bắt đầu đồng bộ')}
                </button>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
