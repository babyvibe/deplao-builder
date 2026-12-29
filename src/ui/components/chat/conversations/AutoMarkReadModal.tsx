/**
 * AutoMarkReadModal - "Tự động đánh dấu đã đọc" (Auto mark as read) (⋮ menu → Auto).
 *
 * Choose the time range of the conversations' last message (default: all), preview how many unread
 * conversations match, then run: one by one, mark read in the app (DB) and on the platform when it
 * has an API. The job keeps running in the background when the popup is closed ("Chạy nền" (Run in background)).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { CheckCircleIcon } from '@/components/common/icons';
import DateInputVN from '@/components/common/inputs/DateInputVN';
import { Spinner } from '@/components/common/PageLoading';
import {
  Button, Checkbox, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, FilterChip,
} from '@/components/ui';
import { useAutoReadStore, AutoReadConversation } from '@/store/chat/autoReadStore';
import {
  AUTO_READ_PRESETS, AutoReadPreset, isValidAutoReadRange, resolveAutoReadRange,
} from '@/lib/chat/read/autoMarkRead';
import { tr } from '../../../../shared/i18n';
import { CHANNEL_CONFIG, getChannelLabel, type Channel } from '../../../../configs/channels/channelConfig';
import { trx } from '@/lib/i18n/trx';

interface Props {
  /** Accounts in scope (active account, or the merged inbox accounts of the selected channel). */
  accountIds: string[];
  /** "Shop A", "3 tài khoản" (3 accounts)… */
  scopeLabel: string;
  onClose: () => void;
}

export default function AutoMarkReadModal({ accountIds, scopeLabel, onClose }: Props) {
  const { job, find, start, stop, reset } = useAutoReadStore(useShallow(s => ({
    job: s.job, find: s.find, start: s.start, stop: s.stop, reset: s.reset,
  })));
  const [preset, setPreset] = useState<AutoReadPreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [includeOthers, setIncludeOthers] = useState(true);
  const [syncPlatform, setSyncPlatform] = useState(true);
  const [matches, setMatches] = useState<AutoReadConversation[] | null>(null);
  const [scanning, setScanning] = useState(false);
  // Show progress / summary only for a job started from this popup (or still running)
  const [showJob, setShowJob] = useState(job.status === 'running');
  const scanRef = useRef(0);

  const range = useMemo(() => resolveAutoReadRange(preset, { from: customFrom, to: customTo }), [preset, customFrom, customTo]);
  const rangeValid = isValidAutoReadRange(range);
  const accountsKey = accountIds.join(',');

  // Preview: unread conversations matching the options (debounced)
  useEffect(() => {
    if (showJob) return;
    if (!rangeValid || accountIds.length === 0) { setMatches([]); return; }
    const scanId = ++scanRef.current;
    setScanning(true);
    const timer = setTimeout(() => {
      find({ accountIds, range, includeOthers })
        .then(list => { if (scanId === scanRef.current) setMatches(list); })
        .catch(() => { if (scanId === scanRef.current) setMatches([]); })
        .finally(() => { if (scanId === scanRef.current) setScanning(false); });
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountsKey, range.from, range.to, rangeValid, includeOthers, showJob]);

  const startJob = () => {
    if (!matches?.length) return;
    start(matches, { syncPlatform });
    setShowJob(true);
  };

  const running = job.status === 'running';
  const finished = showJob && (job.status === 'done' || job.status === 'stopped');
  const percent = job.total ? Math.round((job.done / job.total) * 100) : 0;
  const byChannel = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of matches || []) counts.set(item.channel, (counts.get(item.channel) || 0) + 1);
    return [...counts.entries()];
  }, [matches]);

  // Closing (Esc, overlay, X, Đóng) always runs in the background when a job is running.
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="md">
      <DialogHeader>
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-blue-500/15 text-blue-500 flex items-center justify-center flex-shrink-0">
            <CheckCircleIcon className="w-5 h-5" />
          </span>
          <div className="flex-1 min-w-0">
            <p className="text-15 font-semibold text-foreground">{tr('Tự động đánh dấu đã đọc')}</p>
            <p className="text-xs text-muted-foreground truncate">{trx('Phạm vi: {{scopeLabel}}', { scopeLabel })}</p>
          </div>
        </div>
        <DialogClose title={running ? tr('Đóng - vẫn chạy nền') : tr('Đóng (Esc)')} />
      </DialogHeader>

      <DialogBody className="space-y-4">
        {showJob && (running || finished) ? (
          /* ── Progress / summary ── */
          <div className="space-y-4">
            {running ? (
              <>
                <div>
                  <div className="flex items-center justify-between text-sm mb-1.5">
                    <span className="text-foreground font-medium">{trx('Đang đánh dấu {{done}}/{{total}}', { done: job.done, total: job.total })}</span>
                    <span className="text-muted-foreground tabular-nums">{percent}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-muted overflow-hidden">
                    <div className="h-full bg-blue-500 transition-[width] duration-300" style={{ width: `${percent}%` }} />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground truncate">{job.current ? tr('Hội thoại: {{current}}', { current: job.current }) : tr('Đang chuẩn bị…')}</p>
                </div>
              </>
            ) : (
              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-full bg-green-500/15 text-green-500 flex items-center justify-center flex-shrink-0">
                  <CheckCircleIcon className="w-5 h-5" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-foreground">
                    {job.status === 'stopped' ? tr('Đã dừng sau {{done}}/{{total}} hội thoại', { done: job.done, total: job.total }) : tr('Đã đánh dấu đã đọc {{done}} hội thoại', { done: job.done })}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {trx('Trong {{v1}} giây', { v1: Math.max(1, Math.round((job.finishedAt - job.startedAt) / 1000)) })}
                  </p>
                </div>
              </div>
            )}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border border-border px-2 py-2">
                <p className="text-lg font-semibold text-foreground tabular-nums">{job.synced}</p>
                <p className="text-11 text-muted-foreground">{tr('Đã đồng bộ nền tảng')}</p>
              </div>
              <div className="rounded-xl border border-border px-2 py-2">
                <p className="text-lg font-semibold text-foreground tabular-nums">{job.appOnly}</p>
                <p className="text-11 text-muted-foreground">{tr('Chỉ trong app')}</p>
              </div>
              <div className="rounded-xl border border-border px-2 py-2">
                <p className={`text-lg font-semibold tabular-nums ${job.failed ? 'text-red-500' : 'text-foreground'}`}>{job.failed}</p>
                <p className="text-11 text-muted-foreground">{tr('Lỗi đồng bộ')}</p>
              </div>
            </div>
            {job.errors.length > 0 && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2 max-h-28 overflow-y-auto">
                {job.errors.slice(0, 8).map((err, i) => (
                  <p key={i} className="text-11.5 text-foreground/80 truncate" title={`${err.name}: ${err.error}`}>
                    <b className="font-medium">{err.name}</b>: {err.error}
                  </p>
                ))}
              </div>
            )}
            {running && (
              <p className="text-11.5 text-muted-foreground">
                {tr('Có thể đóng cửa sổ này - tiến trình vẫn chạy nền (xem tiến độ ở menu ⋮). Lỗi đồng bộ không ảnh hưởng: hội thoại vẫn được đánh dấu đã đọc trong app.')}
              </p>
            )}
          </div>
        ) : (
          /* ── Options ── */
          <div className="space-y-4">
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">{tr('Thời gian tin nhắn cuối')}</p>
              <div className="flex flex-wrap gap-1.5">
                {AUTO_READ_PRESETS.map(option => (
                  <FilterChip key={option.id} selected={preset === option.id} onClick={() => setPreset(option.id)}>
                    {option.label}
                  </FilterChip>
                ))}
              </div>
              {preset === 'custom' && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <label className="text-xs text-muted-foreground">
                    {trx('Từ ngày<0/>', { 0: <DateInputVN value={customFrom} max={customTo || undefined} onChange={e => setCustomFrom(e.target.value)}
                      className="mt-1 w-full h-9 px-2 rounded-lg border border-input bg-background text-sm text-foreground" /> })}
                  </label>
                  <label className="text-xs text-muted-foreground">
                    {trx('Đến ngày<0/>', { 0: <DateInputVN value={customTo} min={customFrom || undefined} onChange={e => setCustomTo(e.target.value)}
                      className="mt-1 w-full h-9 px-2 rounded-lg border border-input bg-background text-sm text-foreground" /> })}
                  </label>
                  {!rangeValid && <p className="col-span-2 text-xs text-red-500">{tr('"Từ ngày" phải trước "Đến ngày".')}</p>}
                  {rangeValid && !customFrom && !customTo && <p className="col-span-2 text-xs text-muted-foreground">{tr('Để trống cả 2 ngày = tất cả.')}</p>}
                </div>
              )}
            </div>

            <div className="space-y-3">
              <Checkbox
                checked={includeOthers}
                onCheckedChange={setIncludeOthers}
                label={tr('Gồm cả hội thoại trong "Khác (lưu trữ)"')}
              />
              <Checkbox
                checked={syncPlatform}
                onCheckedChange={setSyncPlatform}
                label={tr('Đồng bộ "đã đọc" lên nền tảng')}
                description={tr('Zalo, Facebook, Facebook Page, Telegram, WhatsApp, Instagram. Telegram Bot không có trạng thái đã đọc, chỉ đánh dấu trong app.')}
              />
            </div>

            <div className="rounded-xl border border-border bg-muted/40 px-3 py-2.5 min-h-[3.25rem] flex items-center">
              {scanning || matches === null ? (
                <span className="flex items-center gap-2 text-sm text-muted-foreground">{trx('<0/> Đang tìm hội thoại chưa đọc…', { 0: <Spinner size={4} /> })}</span>
              ) : matches.length === 0 ? (
                <span className="text-sm text-muted-foreground">{tr('Không có hội thoại chưa đọc nào phù hợp.')}</span>
              ) : (
                <div className="min-w-0">
                  <p className="text-sm text-foreground">{trx('Tìm thấy <0>{{count}}</0> hội thoại chưa đọc', { 0: <b />, count: matches.length })}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {byChannel.map(([channel, count]) => `${channel in CHANNEL_CONFIG ? getChannelLabel(channel as Channel) : channel}: ${count}`).join(' · ')}
                    {' · '}
                    {matches.slice(0, 3).map(item => item.name).join(', ')}{matches.length > 3 ? '…' : ''}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </DialogBody>

      <DialogFooter>
        {running ? (
          <>
            <Button variant="destructive" onClick={stop}>{tr('Dừng')}</Button>
            <Button onClick={onClose}>{tr('Chạy nền')}</Button>
          </>
        ) : finished ? (
          <>
            <Button variant="secondary" onClick={() => { reset(); setShowJob(false); setMatches(null); }}>{tr('Chạy lại')}</Button>
            <Button onClick={onClose}>{tr('Đóng')}</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
            <Button onClick={startJob} disabled={!matches?.length || scanning || !rangeValid}>
              {trx('Bắt đầu{{v1}}', { v1: matches?.length ? ` (${matches.length})` : '' })}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
