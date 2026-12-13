/**
 * BulkMarkRepliedModal: "Đánh dấu đã trả lời hàng loạt" (Bulk mark as replied) (⋮ menu), like "Tự động đánh dấu đã đọc" (Auto mark as read): choose the time range of the
 * last message, preview the number of conversations "chưa trả lời" (not replied) (1:1, the customer sent the last message), then mark them as replied without sending a message.
 *
 * In-app only (Zalo / Facebook / Telegram have no "đã trả lời" (replied) status); stored in the DB (Boss) so the employee machine also
 * sees it. If the customer writes again afterwards, the conversation becomes "chưa trả lời" (not replied) again (shared/chat/replyState: reply_marked_at).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChatIcon, CheckCircleIcon } from '@/components/common/icons';
import DateInputVN from '@/components/common/inputs/DateInputVN';
import { Spinner } from '@/components/common/PageLoading';
import {
  Button, Checkbox, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, FilterChip,
} from '@/components/ui';
import DataAccessor from '@/lib/data/DataAccessor';
import { useChatStore } from '@/store/chat/chatStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import {
  AUTO_READ_PRESETS, AutoReadPreset, isValidAutoReadRange, resolveAutoReadRange,
} from '@/lib/chat/read/autoMarkRead';
import { tr } from '../../../../shared/i18n';
import { CHANNEL_CONFIG, getChannelLabel, type Channel } from '../../../../configs/channels/channelConfig';
import { trx } from '@/lib/i18n/trx';

interface Props {
  /** Accounts in scope (the account being viewed, or the merged-inbox accounts of the channel being filtered). */
  accountIds: string[];
  /** "Shop A", "3 tài khoản" (3 accounts)… */
  scopeLabel: string;
  onClose: () => void;
}

interface UnrepliedConversation {
  accountId: string;
  threadId: string;
  channel: string;
  name: string;
}

/** Number of conversations sent per command (a list of ids in one command / one REST request). */
const MARK_CHUNK = 200;

export default function BulkMarkRepliedModal({ accountIds, scopeLabel, onClose }: Props) {
  const [preset, setPreset] = useState<AutoReadPreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [includeOthers, setIncludeOthers] = useState(true);
  const [matches, setMatches] = useState<UnrepliedConversation[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [phase, setPhase] = useState<'options' | 'running' | 'done'>('options');
  const [done, setDone] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const scanRef = useRef(0);

  const range = useMemo(() => resolveAutoReadRange(preset, { from: customFrom, to: customTo }), [preset, customFrom, customTo]);
  const rangeValid = isValidAutoReadRange(range);
  const accountsKey = accountIds.join(',');

  // Preview: unreplied conversations that match the selection (reads the DB: an employee reads Boss's DB)
  useEffect(() => {
    if (phase !== 'options') return;
    if (!rangeValid || accountIds.length === 0) { setMatches([]); return; }
    const scanId = ++scanRef.current;
    setScanning(true);
    const timer = setTimeout(() => {
      void (async () => {
        const accounts = useAccountStore.getState().accounts;
        const list: UnrepliedConversation[] = [];
        for (const accountId of accountIds) {
          const res = await DataAccessor.getContactsFiltered({
            zaloId: accountId,
            unrepliedOnly: true,
            ...(includeOthers ? {} : { excludeOthers: true }),
            ...(range.from !== undefined ? { fromTs: range.from } : {}),
            ...(range.to !== undefined ? { toTs: range.to } : {}),
          }).catch(() => ({ success: false, contacts: [] as any[] }));
          const channel = accounts.find(a => a.zalo_id === accountId)?.channel || 'zalo';
          for (const row of res?.contacts || []) {
            if (!row?.contact_id) continue;
            list.push({ accountId, threadId: String(row.contact_id), channel, name: row.alias || row.display_name || String(row.contact_id) });
          }
        }
        if (scanId === scanRef.current) setMatches(list);
      })().finally(() => { if (scanId === scanRef.current) setScanning(false); });
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountsKey, range.from, range.to, rangeValid, includeOthers, phase]);

  const run = async () => {
    if (!matches?.length) return;
    setPhase('running');
    setDone(0);
    setErrors([]);
    const byAccount = new Map<string, string[]>();
    for (const item of matches) byAccount.set(item.accountId, [...(byAccount.get(item.accountId) || []), item.threadId]);
    let count = 0;
    const failures: string[] = [];
    for (const [accountId, threadIds] of byAccount) {
      for (let i = 0; i < threadIds.length; i += MARK_CHUNK) {
        const chunk = threadIds.slice(i, i + MARK_CHUNK);
        const res = await DataAccessor.markConversationsReplied({ zaloId: accountId, contactIds: chunk, replied: true })
          .catch((err: any) => ({ success: false, items: [] as any[], error: err?.message || String(err) }));
        if (res.success) {
          useChatStore.getState().applyReplyStates(accountId, res.items);
          count += res.items.length;
        } else {
          failures.push(res.error || tr('Không cập nhật được'));
        }
        setDone(count);
      }
    }
    setErrors(failures);
    setPhase('done');
  };

  const byChannel = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of matches || []) counts.set(item.channel, (counts.get(item.channel) || 0) + 1);
    return [...counts.entries()];
  }, [matches]);
  const total = matches?.length || 0;
  const percent = total ? Math.round((done / total) * 100) : 0;

  // The popup cannot be closed while the marking runs.
  return (
    <Dialog open onOpenChange={open => { if (!open && phase !== 'running') onClose(); }} size="md">
      <DialogHeader>
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-blue-500/15 text-blue-500 flex items-center justify-center flex-shrink-0">
            <ChatIcon className="w-5 h-5" />
          </span>
          <div className="flex-1 min-w-0">
            <p className="text-15 font-semibold text-foreground">{tr('Đánh dấu đã trả lời hàng loạt')}</p>
            <p className="text-xs text-muted-foreground truncate">{trx('Phạm vi: {{scopeLabel}}', { scopeLabel })}</p>
          </div>
        </div>
        <DialogClose title={tr('Đóng (Esc)')} disabled={phase === 'running'} />
      </DialogHeader>

      <DialogBody className="space-y-4">
        {phase === 'running' ? (
          <div>
            <div className="flex items-center justify-between text-sm mb-1.5">
              <span className="text-foreground font-medium">{trx('Đang đánh dấu {{done}}/{{total}}', { done, total })}</span>
              <span className="text-muted-foreground tabular-nums">{percent}%</span>
            </div>
            <div className="h-2 rounded-full bg-muted overflow-hidden">
              <div className="h-full bg-blue-500 transition-[width] duration-300" style={{ width: `${percent}%` }} />
            </div>
          </div>
        ) : phase === 'done' ? (
          <div className="space-y-3">
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-full bg-green-500/15 text-green-500 flex items-center justify-center flex-shrink-0">
                <CheckCircleIcon className="w-5 h-5" />
              </span>
              <div>
                <p className="text-sm font-semibold text-foreground">{trx('Đã đánh dấu đã trả lời {{done}} hội thoại', { done })}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{tr('Khách nhắn tiếp thì hội thoại tự chuyển lại "Chưa trả lời".')}</p>
              </div>
            </div>
            {errors.length > 0 && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2 max-h-28 overflow-y-auto">
                {errors.slice(0, 6).map((error, i) => <p key={i} className="text-11.5 text-foreground/80 truncate" title={error}>{error}</p>)}
              </div>
            )}
          </div>
        ) : (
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

            <Checkbox
              checked={includeOthers}
              onCheckedChange={setIncludeOthers}
              label={tr('Gồm cả hội thoại trong "Khác (lưu trữ)"')}
            />

            <p className="text-xs text-muted-foreground">
              {tr('Chỉ hội thoại 1:1 mà tin cuối là của khách. Chỉ đánh dấu trong app, không gửi tin — Zalo / Facebook / Telegram không có trạng thái "đã trả lời".')}
            </p>

            <div className="rounded-xl border border-border bg-muted/40 px-3 py-2.5 min-h-[3.25rem] flex items-center">
              {scanning || matches === null ? (
                <span className="flex items-center gap-2 text-sm text-muted-foreground">{trx('<0/> Đang tìm hội thoại chưa trả lời…', { 0: <Spinner size={4} /> })}</span>
              ) : matches.length === 0 ? (
                <span className="text-sm text-muted-foreground">{tr('Không có hội thoại chưa trả lời nào phù hợp.')}</span>
              ) : (
                <div className="min-w-0">
                  <p className="text-sm text-foreground">{trx('Tìm thấy <0>{{count}}</0> hội thoại chưa trả lời', { 0: <b />, count: matches.length })}</p>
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
        {phase === 'done' ? (
          <>
            <Button variant="secondary" onClick={() => { setPhase('options'); setMatches(null); }}>{tr('Chạy lại')}</Button>
            <Button onClick={onClose}>{tr('Đóng')}</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={phase === 'running'}>{tr('Huỷ')}</Button>
            <Button onClick={() => { void run(); }} disabled={phase === 'running' || !matches?.length || scanning || !rangeValid}>
              {trx('Đánh dấu đã trả lời{{v1}}', { v1: matches?.length ? ` (${matches.length})` : '' })}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
