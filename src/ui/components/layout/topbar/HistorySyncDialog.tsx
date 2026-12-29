/**
 * "Tải tin nhắn cũ" dialog of the top bar button, one UI for every channel other than Zalo (Facebook, Facebook Page, personal Telegram,
 * Instagram, WhatsApp; Zalo has its phone sync). Missed messages load by themselves on every channel; this downloads the
 * history of a time range the user picks, for every conversation active in it, in the background on the Boss machine.
 * Each channel shows its own notes: Facebook, a Page and Instagram ask to confirm the checkpoint risk, WhatsApp needs the phone
 * online, Telegram stops at 5,000 messages per chat. A running Facebook catch-up shows here too and can be stopped; starting
 * a download replaces it. Closing the dialog leaves the run going (HistorySyncWatcher reports the end).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { startHistorySync, cancelHistorySync, getHistorySyncStatus } from '@/lib/chat/history/historySyncApi';
import { historyChannelOfAccount } from '@/lib/chat/history/historySyncUi';
import { useAppStore } from '@/store/app/appStore';
import { useHistorySyncStore } from '@/store/chat/historySyncStore';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { Spinner } from '@/components/common/PageLoading';
import { AlertIcon, HistoryIcon, PauseIcon } from '@/components/common/icons';
import AccountSelect from '@/components/common/accounts/AccountSelect';
import {
  type RangePreset, SyncRangePicker, WEEK_DAYS, describeRange, resolveRange, startOfDaysAgo, toDateInput,
} from '@/components/common/inputs/SyncRangePicker';
import {
  Button, Checkbox, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField,
} from '@/components/ui';
import { trx } from '@/lib/i18n/trx';
import { isHistorySyncActive, type HistorySyncChannel } from '../../../../shared/chat/historySync';
import { getChannelLabel } from '../../../../configs/channels/channelConfig';
import { tr, appLocale } from '../../../../shared/i18n';

const fmt = (n: number) => (Number(n) || 0).toLocaleString(appLocale());

const fmtCountdown = (ms: number) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  return `${m}:${String(total % 60).padStart(2, '0')}`;
};

/** Reason for a pause (pacing like a real user, or waiting for the phone / Telegram). */
function pauseText(reason: string | undefined, slowdown: string): string {
  switch (reason) {
    case 'break': return tr('Nghỉ giải lao như người dùng thật');
    case 'long_break': return tr('Nghỉ dài sau nhiều trang');
    case 'budget': return tr('Đã tải nhiều trong thời gian ngắn, chờ cho an toàn');
    case 'slowdown': return slowdown;
    case 'reading': return tr('Đang nghỉ như đang đọc tin');
    case 'thread': return tr('Chuẩn bị mở hội thoại tiếp theo');
    case 'list': return tr('Đang nghỉ giữa hai trang danh sách');
    case 'bridge': return tr('Chờ kết nối Messenger của bridge');
    case 'phone': return tr('Chờ điện thoại gửi tin');
    default: return tr('Đang nghỉ giữa hai trang');
  }
}

interface ChannelCopy {
  intro: string;
  notes: string[];
  allHint: string;
  /** Checkpoint warning to confirm before a run (Meta channels). */
  risk: React.ReactNode | null;
  failed: (count: string) => string;
  slowdown: string;
}

function channelCopy(channel: HistorySyncChannel): ChannelCopy {
  const checkpointAll = tr('Toàn bộ lịch sử của mọi hội thoại: lâu nhất, gửi nhiều yêu cầu nhất (dễ bị checkpoint nhất). Chỉ chọn khi thật sự cần.');
  const failedGeneric = (count: string) => tr('{{v1}} hội thoại chưa tải được, tải lại để thử tiếp.', { v1: count });
  const autoOnReconnect = tr('Tin bị lỡ khi Deplao tắt hoặc mất mạng tự tải khi kết nối lại, không cần làm ở đây.');
  switch (channel) {
    case 'facebook':
      return {
        intro: tr('Tải tin nhắn Messenger trong khoảng thời gian bạn chọn, cho mọi hội thoại có hoạt động trong khoảng đó. Tải lần lượt từng trang, không giới hạn số tin.'),
        notes: [
          tr('Tin bị lỡ khi Deplao tắt hoặc mất mạng đã tự tải (tối đa 7 ngày), không cần làm ở đây.'),
          tr('Tin đã có được bỏ qua; tin mẫu của Trang trước đây hiện rỗng được sửa lại.'),
          tr('Hội thoại mã hoá đầu cuối không tải được tin cũ (Facebook không cho thiết bị mới đọc), chỉ có tin nhận khi Deplao đang chạy.'),
        ],
        allHint: checkpointAll,
        risk: trx('Tin mới và tin bị lỡ vẫn tự về, không cần tải. Tải lịch sử gửi nhiều yêu cầu tới Facebook: Deplao đã giãn nhịp như người dùng thật (nghỉ ngẫu nhiên giữa các trang, nghỉ dài sau 30-50 trang, tối đa khoảng 240 trang / giờ, tự dừng khi Facebook có dấu hiệu hạn chế) nhưng <0>vẫn có thể bị checkpoint</0> (Facebook đòi xác minh hoặc tạm khoá tài khoản). Chọn khoảng thời gian ngắn nhất đủ dùng.', { 0: <strong className="text-orange-300" /> }),
        failed: (count) => tr('{{v1}} hội thoại Facebook chưa trả lời, tải lại để thử tiếp.', { v1: count }),
        slowdown: tr('Facebook đang chậm, giãn thêm thời gian'),
      };
    case 'instagram':
      return {
        intro: tr('Tải tin nhắn Instagram trong khoảng thời gian bạn chọn, cho mọi hội thoại có hoạt động trong khoảng đó, cả tin nhắn chờ. Tải lần lượt từng trang.'),
        notes: [
          autoOnReconnect,
          tr('Tin đã có được bỏ qua; chỗ còn thiếu do tự tải dừng sớm được lấp lại.'),
        ],
        allHint: checkpointAll,
        risk: trx('Tin mới và tin bị lỡ vẫn tự về, không cần tải. Tải lịch sử gửi nhiều yêu cầu tới Instagram: Deplao đã giãn nhịp như người dùng thật và tự dừng khi Instagram có dấu hiệu hạn chế, nhưng <0>vẫn có thể bị checkpoint</0> (Instagram đòi xác minh hoặc tạm khoá tài khoản). Chọn khoảng thời gian ngắn nhất đủ dùng.', { 0: <strong className="text-orange-300" /> }),
        failed: failedGeneric,
        slowdown: tr('Instagram đang chậm, giãn thêm thời gian'),
      };
    case 'facebook_page':
      return {
        intro: tr('Tải tin nhắn của Page trong khoảng thời gian bạn chọn, cho mọi hội thoại có hoạt động trong khoảng đó. Tải lần lượt từng trang.'),
        notes: [
          autoOnReconnect,
          tr('Mở hội thoại nào thì tin mới nhất của hội thoại đó tự về, kéo lên để xem tin cũ hơn. Chỉ tải ở đây khi cần có sẵn tất cả.'),
          tr('Tin đã có được bỏ qua. Video, tệp tải khi bạn mở tới.'),
        ],
        allHint: checkpointAll,
        risk: trx('Tin mới và tin bị lỡ vẫn tự về, không cần tải. Tải lịch sử gửi nhiều yêu cầu tới Facebook: Deplao đã giãn nhịp như người dùng thật và tự dừng khi Facebook có dấu hiệu hạn chế, nhưng <0>tài khoản quản trị Page vẫn có thể bị checkpoint</0> (Facebook đòi xác minh hoặc tạm khoá tài khoản). Chọn khoảng thời gian ngắn nhất đủ dùng.', { 0: <strong className="text-orange-300" /> }),
        failed: failedGeneric,
        slowdown: tr('Facebook đang chậm, giãn thêm thời gian'),
      };
    case 'telegram_user':
      return {
        intro: tr('Tải tin nhắn Telegram trong khoảng thời gian bạn chọn, cho mọi hội thoại có tin trong khoảng đó, cả mục Lưu trữ. Mỗi hội thoại tối đa 5.000 tin.'),
        notes: [
          autoOnReconnect,
          tr('Tin đã có được bỏ qua. Ảnh, video tải khi bạn mở tới.'),
        ],
        allHint: tr('Toàn bộ lịch sử của mọi hội thoại (tối đa 5.000 tin mỗi hội thoại): có thể mất vài giờ.'),
        risk: null,
        failed: failedGeneric,
        slowdown: tr('Telegram yêu cầu chờ, tự chạy tiếp sau đó'),
      };
    case 'whatsapp':
      return {
        intro: tr('Xin điện thoại gửi tin nhắn cũ cho mọi hội thoại có tin trong khoảng thời gian bạn chọn, mỗi lần 50 tin, đến khi đủ khoảng đó. Mỗi hội thoại tối đa 5.000 tin.'),
        notes: [
          tr('Tin bị lỡ khi Deplao tắt được WhatsApp gửi lại khi kết nối lại, không cần làm ở đây.'),
          tr('Điện thoại phải bật và có mạng suốt lúc tải: tin cũ do điện thoại gửi, không phải máy chủ WhatsApp.'),
          tr('Tin đã có được bỏ qua.'),
        ],
        allHint: tr('Toàn bộ lịch sử điện thoại còn giữ (tối đa 5.000 tin mỗi hội thoại): có thể mất vài giờ.'),
        risk: null,
        failed: failedGeneric,
        slowdown: tr('Đang nghỉ giữa hai trang'),
      };
  }
}

export interface HistorySyncDialogProps {
  accountId: string;
  /** Accounts with a history download (picker shown when there are several). */
  accounts: AccountInfo[];
  onAccountChange: (accountId: string) => void;
  onClose: () => void;
}

export default function HistorySyncDialog({ accountId, accounts, onAccountChange, onClose }: HistorySyncDialogProps) {
  const showNotification = useAppStore(s => s.showNotification);
  const account = accounts.find(a => a.zalo_id === accountId);
  const channel = historyChannelOfAccount(account);
  const status = useHistorySyncStore(s => s.statuses[accountId]) ?? null;
  const [busy, setBusy] = useState(false);
  const [rangePreset, setRangePreset] = useState<RangePreset>('week');
  const [customFrom, setCustomFrom] = useState(() => toDateInput(startOfDaysAgo(WEEK_DAYS)));
  const [customTo, setCustomTo] = useState(() => toDateInput(new Date()));
  // Each run confirms again that the checkpoint warning was read (unticked on open, on another account and after a start)
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [riskError, setRiskError] = useState(false);
  const riskRef = useRef<HTMLButtonElement>(null);
  // Countdown of the pause shown in the status box
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    setRiskAccepted(false);
    setRiskError(false);
  }, [accountId]);

  // A run the watcher has not heard of yet (the app reloaded mid-run): ask main once
  useEffect(() => {
    if (!channel) return;
    let cancelled = false;
    getHistorySyncStatus(channel, accountId)
      .then(res => { if (!cancelled && res?.status) useHistorySyncStore.getState().seedStatus(res.status); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [accountId, channel]);

  const running = isHistorySyncActive(status);
  // A catch-up runs (Facebook): a download can still start (it replaces the catch-up)
  const catchUpRunning = running && status?.kind === 'catchup';
  const pausedMs = running && status?.pausedUntil ? status.pausedUntil - nowTick : 0;
  useEffect(() => {
    if (!running || !status?.pausedUntil) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    setNowTick(Date.now());
    return () => window.clearInterval(timer);
  }, [running, status?.pausedUntil]);

  const copy = useMemo(() => (channel ? channelCopy(channel) : null), [channel]);

  const handleStart = useCallback(async () => {
    if (busy || !channel) return;
    const { range, error } = resolveRange(rangePreset, customFrom, customTo);
    if (!range) {
      // SyncRangePicker already shows the reason under the dates
      showNotification(error || tr('Khoảng thời gian không hợp lệ'), 'error');
      return;
    }
    if (copy?.risk && !riskAccepted) {
      setRiskError(true);
      riskRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const res = await startHistorySync(channel, accountId, range);
      if (res.status) useHistorySyncStore.getState().setStatus(res.status);
      if (!res.success && !res.status) showNotification(res.error || tr('Không thể bắt đầu đồng bộ'), 'error');
      else setRiskAccepted(false);
    } catch (e: any) {
      showNotification(tr('Lỗi: {{v1}}', { v1: (e?.message || tr('Không thể bắt đầu đồng bộ')) }), 'error');
    } finally {
      setBusy(false);
    }
  }, [accountId, busy, channel, copy, riskAccepted, rangePreset, customFrom, customTo, showNotification]);

  const handleCancel = useCallback(async () => {
    if (!channel) return;
    const res = await cancelHistorySync(channel, accountId).catch(() => null);
    if (res?.status) useHistorySyncStore.getState().setStatus(res.status);
  }, [accountId, channel]);

  if (!channel || !copy) return null;

  const idle = !status || status.stage === 'idle';
  const finished = !!status && (status.stage === 'completed' || status.stage === 'failed' || status.stage === 'cancelled');
  const progress = status && status.threadsTotal > 0 ? Math.min(100, Math.round((status.threadsDone / status.threadsTotal) * 100)) : 0;
  const canStart = !running || catchUpRunning;
  const accountName = account?.full_name || account?.display_name || accountId;

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size="sm">
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle className="flex items-center gap-2">
            <HistoryIcon className="size-5 shrink-0 text-muted-foreground" />
            {tr('Tải tin nhắn cũ')}
          </DialogTitle>
          <DialogDescription className="truncate">
            {accounts.length > 1 ? getChannelLabel(channel) : `${getChannelLabel(channel)} · ${accountName}`}
          </DialogDescription>
          {status?.range && !idle && (
            <p className="mt-1 truncate text-13 text-subtle-foreground">{trx('Khoảng thời gian: {{v1}}', { v1: describeRange(status.range) })}</p>
          )}
        </div>
        <DialogClose />
      </DialogHeader>

      <DialogBody className="space-y-4">
        {accounts.length > 1 && (
          <FormField label={tr('Tài khoản')}>
            <AccountSelect
              accounts={accounts}
              value={accountId}
              onChange={(id) => { if (id) onAccountChange(id); }}
              triggerClassName="w-full"
              aria-label={tr('Tài khoản')}
            />
          </FormField>
        )}

        {idle ? (
          <div className="space-y-2 text-sm leading-relaxed text-foreground/80">
            <p>{copy.intro}</p>
            <ul className="list-inside list-disc space-y-1 text-13 text-muted-foreground">
              {copy.notes.map(note => <li key={note}>{note}</li>)}
              <li>{tr('Tải nhiều có thể mất vài giờ. Đóng hộp thoại, việc tải vẫn chạy nền.')}</li>
            </ul>
          </div>
        ) : status && (
          <>
            <div className={`rounded-xl px-3.5 py-2.5 text-sm ${
              status.stage === 'failed' ? 'border border-red-500/30 bg-red-500/10 text-red-300'
                : status.stage === 'completed' ? 'border border-green-500/30 bg-green-500/10 text-green-300'
                  : status.stage === 'cancelled' ? 'border border-yellow-500/30 bg-yellow-500/10 text-yellow-300'
                    : 'border border-border bg-background/60 text-foreground/80'}`}
            >
              <div className="flex items-center gap-2">
                {running && <Spinner size={3} />}
                <span className="min-w-0 break-words">{status.error || status.message}</span>
              </div>
              {running && status.currentThreadName && (
                <p className="mt-1 truncate text-13 text-muted-foreground">{trx('Đang tải: {{currentThreadName}}', { currentThreadName: status.currentThreadName })}</p>
              )}
              {status.kind === 'catchup' && (
                <p className="mt-1 text-13 text-muted-foreground">{tr('Tự tải tin bị lỡ khi Deplao tắt hoặc mất kết nối')}</p>
              )}
              {pausedMs > 0 && (
                <p className="mt-1 text-13 text-muted-foreground">
                  <PauseIcon className="size-3.5 inline-block align-[-0.125em] mr-1" />{trx('{{v1}} · còn {{v2}}', { v1: pauseText(status.pauseReason, copy.slowdown), v2: fmtCountdown(pausedMs) })}
                </p>
              )}
            </div>

            {running && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                {status.stage === 'listing' || status.threadsTotal === 0
                  ? <div className="h-full w-1/3 animate-pulse bg-blue-500/70" />
                  : <div className="h-full origin-left bg-blue-500 transition-transform duration-300" style={{ transform: `scaleX(${progress / 100})` }} />}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 text-13">
              <div className="rounded-lg border border-border bg-card px-3 py-2">
                <div className="text-subtle-foreground">{tr('Tin mới')}</div>
                <div className="text-sm font-semibold text-foreground">{fmt(status.messagesSaved)}</div>
              </div>
              <div className="rounded-lg border border-border bg-card px-3 py-2">
                <div className="text-subtle-foreground">{tr('Hội thoại')}</div>
                <div className="text-sm font-semibold text-foreground">
                  {fmt(status.threadsDone)}
                  <span className="font-normal text-subtle-foreground">/{fmt(status.threadsTotal)}</span>
                </div>
              </div>
              {finished && (status.skippedE2EE > 0 || status.failedThreads > 0 || status.messagesReceived > status.messagesSaved) && (
                <div className="col-span-2 leading-relaxed text-subtle-foreground">
                  {status.messagesReceived > status.messagesSaved && tr('{{v1}} tin đã có trong máy. ', { v1: fmt(status.messagesReceived - status.messagesSaved) })}
                  {status.skippedE2EE > 0 && tr('{{v1}} hội thoại mã hoá đầu cuối không tải được tin cũ. ', { v1: fmt(status.skippedE2EE) })}
                  {status.failedThreads > 0 && copy.failed(fmt(status.failedThreads))}
                </div>
              )}
            </div>
          </>
        )}

        {canStart && (
          <div className={idle ? '' : 'border-t border-border/60 pt-3'}>
            <SyncRangePicker
              preset={rangePreset}
              from={customFrom}
              to={customTo}
              onPreset={setRangePreset}
              onFrom={setCustomFrom}
              onTo={setCustomTo}
              allHint={copy.allHint}
            />
          </div>
        )}

        {canStart && copy.risk && (
          <div className="flex items-start gap-2.5 rounded-xl border border-orange-500/30 bg-orange-500/10 p-3">
            <span className="mt-0.5 text-orange-400"><AlertIcon className="size-4" /></span>
            <div className="min-w-0">
              <p className="mb-0.5 text-13 font-semibold text-orange-500">{tr('Không cần tin nhắn cũ thì đừng tải')}</p>
              <p className="text-13 leading-relaxed text-orange-400">{copy.risk}</p>
              <Checkbox
                ref={riskRef}
                className="mt-2"
                checked={riskAccepted}
                onCheckedChange={(next) => { setRiskAccepted(next); if (next) setRiskError(false); }}
                label={tr('Tôi hiểu rủi ro và vẫn muốn tải')}
                aria-invalid={riskError || undefined}
              />
              {riskError && !riskAccepted && (
                <p role="alert" className="mt-1 text-13 text-destructive">{tr('Đọc cảnh báo và chọn "Tôi hiểu rủi ro" trước khi tải')}</p>
              )}
            </div>
          </div>
        )}
      </DialogBody>

      <DialogFooter>
        <Button variant="secondary" onClick={onClose} title={running ? tr('Đồng bộ vẫn tiếp tục chạy nền') : undefined}>
          {running ? tr('Ẩn') : tr('Đóng')}
        </Button>
        {catchUpRunning && (
          <Button variant="destructive" onClick={handleCancel}>{tr('Dừng')}</Button>
        )}
        {running && !catchUpRunning ? (
          <Button variant="destructive" onClick={handleCancel}>{tr('Huỷ đồng bộ')}</Button>
        ) : (
          <Button onClick={handleStart} loading={busy}>
            {!idle && !catchUpRunning ? tr('Đồng bộ lại') : tr('Bắt đầu đồng bộ')}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
