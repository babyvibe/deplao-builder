/**
 * The "Nhật ký" tab: what the AI agents did (tool, agent, account · conversation, result, duration), filtered by time
 * (today, the last 7 days, everything kept), by kind (everything, only the messages that went out) and by connection.
 * A sent message shows its text, read from the chat each time (the log keeps ids only; nothing of a conversation hidden with a
 * PIN). A click on a row opens its conversation, at the message the agent sent. Rows are memoized; the list refreshes every 10 s.
 */
import React, { useMemo, useState } from 'react';
import { Button, Select } from '@/components/ui';
import { CheckIcon } from '@/components/common/icons';
import { Notice, SettingsSection } from '@/components/settings/settingsUi';
import { CloudSpinner } from '@/components/settings/cloud/cloudUi';
import { PreviewText } from '@/components/chat/messages/PreviewText';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useChatStore } from '@/store/chat/chatStore';
import { cn } from '@/lib/cn';
import type { McpConnectionView, McpToolCallLog } from '../../../shared/mcp/types';
import { formatDateTime, formatNumber, formatTime, tr } from '../../../shared/i18n';
import { outcomeInfo, toolLabel } from './labels';
import { openLogChat, sentPreview } from './logChat';
import { useMcpLogs, type McpLogRange } from './useMcpStatus';

const PAGE = 50;
const MAX_ROWS = 500;
const DEFAULT_DAYS = 7;

/** The range and the kind picked last, kept while the app runs (the tab content unmounts when another tab is open). */
let rememberedRange: McpLogRange | null = null;
let rememberedSent = false;

interface RowModel {
  log: McpToolCallLog;
  when: string;
  /** "cursor-vscode (Cursor)": the agent that made the call, then the connection when it says something more. */
  who: string;
  accountName: string | null;
  threadName: string | null;
  /** What the agent said, for a message that went out. */
  said: string;
  /** Account to open the conversation with; null = no click (no conversation, a hidden one, an account no longer in Deplao). */
  openWith: string | null;
}

function sameLocalDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** Ranges offered for a retention of `keepDays`: today, the last 7 days (when the log keeps that long) and everything kept. */
export function logRangeOptions(keepDays: number): McpLogRange[] {
  const keep = Math.max(1, Math.floor(keepDays) || 30);
  return ['today', ...new Set([Math.min(DEFAULT_DAYS, keep), keep])];
}

function rangeLabel(range: McpLogRange): string {
  return range === 'today' ? tr('Hôm nay') : tr('{{count}} ngày qua', { count: range });
}

function LogRowImpl({ model }: { model: RowModel }) {
  const { log, when, who, accountName, threadName, said, openWith } = model;
  const info = outcomeInfo(log.outcome);
  const content = (
    <>
      <time className="w-14 shrink-0 tabular-nums text-muted-foreground" dateTime={new Date(log.at).toISOString()}>{when}</time>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-foreground">
          <span className="font-medium">{toolLabel(log.tool)}</span>
          {who && <span className="text-muted-foreground">{` · ${who}`}</span>}
        </span>
        {(accountName || threadName) && (
          <span className="block truncate text-muted-foreground">
            {accountName}
            {accountName && threadName ? ' · ' : ''}
            {threadName && <span className="pv-name">{threadName}</span>}
          </span>
        )}
        {said && <span className="pv-message block truncate text-foreground"><PreviewText text={said} /></span>}
      </span>
      <span
        title={log.errorCode || undefined}
        className={cn(
          'flex shrink-0 items-center gap-1.5 text-right',
          info.tone === 'ok' && 'text-success',
          info.tone === 'error' && 'text-destructive',
          info.tone === 'wait' && 'text-warning',
          info.tone === 'muted' && 'text-muted-foreground',
        )}
      >
        {info.tone === 'ok' && <span aria-hidden="true" className="inline-flex"><CheckIcon className="size-3.5" /></span>}
        <span className={cn(log.outcome === 'ok' && 'sr-only')}>{info.label}</span>
        {info.showDuration && <span className="tabular-nums text-muted-foreground">{`${formatNumber(log.tookMs)} ms`}</span>}
      </span>
    </>
  );
  return (
    <li>
      {openWith ? (
        <button
          type="button"
          onClick={() => openLogChat(log, openWith)}
          title={log.messageId ? tr('Xem tin này trong hội thoại') : tr('Mở hội thoại')}
          className="pv-reveal flex w-full items-start gap-3 px-4 py-2.5 text-left text-13 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        >
          {content}
        </button>
      ) : (
        <div className="pv-reveal flex items-start gap-3 px-4 py-2.5 text-13">{content}</div>
      )}
    </li>
  );
}

/** A log row changes only when its message is approved, recalled or read again, so comparing the shown fields is enough. */
const LogRow = React.memo(LogRowImpl, (a, b) =>
  a.model.log.id === b.model.log.id
  && a.model.log.outcome === b.model.log.outcome
  && a.model.log.tookMs === b.model.log.tookMs
  && a.model.log.messageId === b.model.log.messageId
  && a.model.when === b.model.when
  && a.model.who === b.model.who
  && a.model.accountName === b.model.accountName
  && a.model.threadName === b.model.threadName
  && a.model.said === b.model.said
  && a.model.openWith === b.model.openWith);

export default function McpLogsPanel({ connections, filterId, onFilterChange, retentionDays, enabled }: {
  connections: McpConnectionView[];
  /** '' = every connection. */
  filterId: string;
  onFilterChange: (id: string) => void;
  /** How many days the log keeps (setting mcp_log_retention_days). */
  retentionDays: number;
  enabled: boolean;
}) {
  const accounts = useAccountStore((s) => s.accounts);
  const [limit, setLimit] = useState(PAGE);
  const options = logRangeOptions(retentionDays);
  const keep = options[options.length - 1] as number;
  const [picked, setPicked] = useState<McpLogRange>(() => rememberedRange ?? Math.min(DEFAULT_DAYS, keep));
  // A shorter retention set meanwhile caps the range.
  const range: McpLogRange = picked === 'today' ? 'today' : Math.min(picked, keep);
  const [sent, setSent] = useState(rememberedSent);
  const { logs, loaded, error, refresh } = useMcpLogs({ connectionId: filterId || undefined, limit, range, sent }, enabled);

  const pickRange = (value: string) => {
    const next: McpLogRange = value === 'today' ? 'today' : Number(value);
    rememberedRange = next;
    setLimit(PAGE);
    setPicked(next);
  };

  const pickSent = (value: boolean) => {
    rememberedSent = value;
    setLimit(PAGE);
    setSent(value);
  };

  const rows = useMemo<RowModel[]>(() => {
    const now = Date.now();
    // A Facebook account may be named by its facebook_id; the chat keys everything by the account's own id.
    const accountOf = (id: string) => accounts.find((a) => a.zalo_id === id || a.facebook_id === id);
    // The name comes with the row; without it, from the chat store as it is now (not subscribed: the log does not need to repaint
    // on every message).
    const contacts = useChatStore.getState().contacts;
    const threadIndex = new Map<string, Map<string, string>>();
    const threadName = (accountId: string, threadId: string): string => {
      let byId = threadIndex.get(accountId);
      if (!byId) {
        byId = new Map((contacts[accountId] || []).map((c) => [c.contact_id, c.alias || c.display_name || c.contact_id]));
        threadIndex.set(accountId, byId);
      }
      return byId.get(threadId) || threadId;
    };
    const who = (log: McpToolCallLog): string => {
      const agent = (log.clientName || '').trim();
      // Filtered to one connection, its name says nothing new.
      if (!agent) return filterId ? '' : log.connectionName;
      return filterId || agent === log.connectionName ? agent : `${agent} (${log.connectionName})`;
    };
    return logs.map((log) => {
      const account = log.accountId ? accountOf(log.accountId) : undefined;
      const hidden = !!log.chat?.hidden;
      return {
        log,
        when: sameLocalDay(log.at, now)
          ? formatTime(log.at)
          : formatDateTime(log.at, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
        who: who(log),
        accountName: account ? (account.full_name || account.display_name || account.zalo_id) : log.accountId,
        threadName: !log.accountId || !log.threadId ? null
          : hidden ? tr('Hội thoại ẩn')
          : log.chat?.name || threadName(account?.zalo_id || log.accountId, log.threadId),
        said: sentPreview(log),
        openWith: account && log.threadId && !hidden ? account.zalo_id : null,
      };
    });
  }, [logs, accounts, filterId]);

  const canMore = logs.length >= limit && limit < MAX_ROWS;
  const empty = sent
    ? (range === 'today' ? tr('Hôm nay AI chưa gửi tin nào.') : tr('Trong {{days}} ngày qua AI chưa gửi tin nào.', { days: range }))
    : (range === 'today'
      ? tr('Hôm nay chưa có lệnh nào của AI agent.')
      : tr('Chưa có lệnh nào của AI agent trong {{days}} ngày qua.', { days: range }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={tr('Khoảng thời gian')}
          controlSize="sm"
          wrapperClassName="w-auto min-w-40"
          value={String(range)}
          onChange={(e) => pickRange(e.target.value)}
        >
          {options.map((option) => <option key={String(option)} value={String(option)}>{rangeLabel(option)}</option>)}
        </Select>
        <Select
          aria-label={tr('Loại việc')}
          controlSize="sm"
          wrapperClassName="w-auto min-w-40"
          value={sent ? 'sent' : ''}
          onChange={(e) => pickSent(e.target.value === 'sent')}
        >
          <option value="">{tr('Mọi việc')}</option>
          <option value="sent">{tr('Tin đã gửi')}</option>
        </Select>
        <Select
          aria-label={tr('Lọc theo kết nối')}
          controlSize="sm"
          wrapperClassName="w-auto min-w-[13.75rem]"
          value={filterId}
          onChange={(e) => { setLimit(PAGE); onFilterChange(e.target.value); }}
        >
          <option value="">{tr('Mọi kết nối')}</option>
          {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </div>

      <SettingsSection
        flush
        bodyClassName="overflow-hidden"
        footer={tr('Nhật ký không lưu nội dung tin nhắn. Tin AI đã gửi lấy từ chính hội thoại, bấm vào dòng để mở.')}
      >
        {error && (
          <div className="p-3">
            <Notice tone="destructive" action={<Button variant="secondary" size="sm" onClick={() => { void refresh(); }}>{tr('Thử lại')}</Button>}>
              {tr('Chưa tải được nhật ký: {{message}}', { message: error.message })}
            </Notice>
          </div>
        )}
        {!loaded && !error ? (
          <div className="flex justify-center py-8"><CloudSpinner /></div>
        ) : rows.length === 0 ? (
          // A failed load is not "no calls yet": the error above says what went wrong.
          error ? null : <p className="px-4 py-8 text-center text-13 text-muted-foreground">{empty}</p>
        ) : (
          <>
            <ul className="divide-y divide-border/60">
              {rows.map((model) => <LogRow key={model.log.id} model={model} />)}
            </ul>
            {canMore && (
              <div className="flex justify-center border-t border-border/60 p-2.5">
                <Button variant="ghost" size="sm" onClick={() => setLimit((n) => Math.min(MAX_ROWS, n + PAGE))}>{tr('Xem thêm')}</Button>
              </div>
            )}
          </>
        )}
      </SettingsSection>
    </div>
  );
}
