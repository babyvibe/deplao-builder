import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DataAccessor, { type SendLogCounts } from '@/lib/data/DataAccessor';
import ipc from '@/lib/ipc';
import { cn } from '@/lib/cn';
import { Badge, Button, EmptyState, Input, Select } from '@/components/ui';
import { AlertIcon, DownloadIcon, RefreshIcon, SearchIcon, ChartIcon } from '@/components/common/icons';
import { formatSentAt } from '@/lib/crm/campaignView';
import { tr, appLocale } from '../../../../shared/i18n';
import { ContactAvatar, StyledLogText } from './CampaignParts';
import SendLogDetailDialog, { sendTypeText, type SendLogEntry } from '../queue/SendLogDetailDialog';
import { formatPhone } from '@/lib/contacts/phoneUtils';

/** Rows loaded per request ("Tải thêm" adds one more step). */
const LOG_PAGE = 300;
/** Queue events arrive per contact: coalesce them into one reload. */
const RELOAD_DEBOUNCE_MS = 1500;
/** Wait for the user to stop typing before asking the server. */
const SEARCH_DEBOUNCE_MS = 300;
/** Upper bound of rows pulled for the CSV export. */
const EXPORT_LIMIT = 100000;

type LogFilter = 'all' | 'sent' | 'failed';
type TypeFilter = 'all' | 'message' | 'friend_request' | 'invite_to_group';

type SendLogRow = SendLogEntry;

interface CampaignSendLogProps {
  campaignId: number;
  zaloId: string;
  /** Campaign contacts: used only to find avatars by contact_id. */
  contacts?: Array<{ contact_id: string; avatar?: string }>;
}

const sendTypeLabel = sendTypeText;

function escapeCSV(val: unknown): string {
  const s = String(val ?? '');
  // Keep long digit strings (phones, UIDs) as text in Excel
  if (/^\d+$/.test(s) && s.length >= 5) return '="' + s + '"';
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

const LogRow = React.memo(function LogRow({ log, avatar, showType, onOpen }: { log: SendLogRow; avatar?: string; showType: boolean; onOpen: (log: SendLogRow) => void }) {
  const failed = log.status === 'failed';
  const name = log.display_name || log.contact_id || '?';
  const secondary = log.phone || (log.contact_id && log.contact_id !== log.display_name ? log.contact_id : '');
  return (
    <li className="flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-muted/40" onClick={() => onOpen(log)}>
      <ContactAvatar src={avatar} name={name} className="h-8 w-8" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-13 font-medium text-foreground">{name}</p>
        {secondary && <p className="truncate font-mono text-11 text-subtle-foreground">{secondary}</p>}
        {log.message && <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-xs text-muted-foreground" title={log.message}><StyledLogText log={log} /></p>}
        {failed && log.error && <p className="mt-0.5 line-clamp-2 break-words text-11 text-destructive" title={log.error}>{log.error}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5">
        <div className="flex items-center gap-1">
          {showType && <Badge size="sm" variant="outline" className="font-normal text-muted-foreground">{sendTypeLabel(log.send_type)}</Badge>}
          <Badge size="sm" variant={failed ? 'destructive' : 'success'} dot>{failed ? tr('Lỗi') : tr('Đã gửi')}</Badge>
        </div>
        {log.sent_at > 0 && <span className="text-11 tabular-nums text-subtle-foreground">{formatSentAt(log.sent_at)}</span>}
      </div>
      <button type="button" aria-label={tr('Xem data request / response')} title={tr('Xem data request / response')}
        onClick={e => { e.stopPropagation(); onOpen(log); }}
        className="press-sm inline-flex size-7 shrink-0 items-center justify-center self-center rounded-md text-subtle-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" />
        </svg>
      </button>
    </li>
  );
});

export default function CampaignSendLog({ campaignId, zaloId, contacts }: CampaignSendLogProps) {
  const [logs, setLogs] = useState<SendLogRow[]>([]);
  const [counts, setCounts] = useState<SendLogCounts | null>(null);
  const [limit, setLimit] = useState(LOG_PAGE);
  const [loadedFor, setLoadedFor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<LogFilter>('all');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [detail, setDetail] = useState<SendLogRow | null>(null);
  const [exporting, setExporting] = useState(false);
  const seq = useRef(0);
  const limitRef = useRef(limit);
  limitRef.current = limit;

  const filterOpts = useCallback(() => ({
    campaignId,
    ...(filter !== 'all' ? { status: filter } : {}),
    ...(typeFilter !== 'all' ? { sendType: typeFilter } : {}),
    ...(search ? { search } : {}),
  }), [campaignId, filter, typeFilter, search]);

  const load = useCallback(async (nextLimit?: number) => {
    const mine = ++seq.current;
    const useLimit = nextLimit ?? limitRef.current;
    setLoading(true);
    try {
      const res = await DataAccessor.getSendLog({ zaloId, opts: { ...filterOpts(), limit: useLimit, withCounts: true } });
      if (mine !== seq.current) return;
      if (res?.success) {
        setLogs((res.logs || []) as SendLogRow[]);
        if (res.counts) setCounts(res.counts);
        setLoadedFor(campaignId);
        setLoadError(false);
      } else {
        setLoadError(true);
      }
    } catch {
      if (mine === seq.current) setLoadError(true);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [zaloId, campaignId, filterOpts]);

  // Campaign changed: drop everything of the previous one
  useEffect(() => {
    setQuery('');
    setSearch('');
    setFilter('all');
    setTypeFilter('all');
    setCounts(null);
    setLogs([]);
    setLoadedFor(null);
    setDetail(null);
  }, [zaloId, campaignId]);

  // Search box: ask the server only after typing stops
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // Campaign, chip, type or search changed: start over with the first page
  useEffect(() => {
    setLimit(LOG_PAGE);
    void load(LOG_PAGE);
  }, [load]);

  // Live updates: reload (debounced) while this tab is mounted
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (data: any) => {
      if (data?.campaignId !== campaignId) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void load(); }, RELOAD_DEBOUNCE_MS);
    };
    const unsubUpdate = ipc.on?.('crm:queueUpdate', schedule);
    const unsubDone = ipc.on?.('crm:campaignDone', schedule);
    return () => {
      if (timer) clearTimeout(timer);
      unsubUpdate?.();
      unsubDone?.();
    };
  }, [campaignId, load]);

  const ready = loadedFor === campaignId;
  const avatars = useMemo(() => new Map((contacts || []).map(c => [String(c.contact_id), c.avatar || ''])), [contacts]);
  const typeKeys = useMemo(
    () => (['message', 'friend_request', 'invite_to_group'] as const).filter(t => (counts?.byType?.[t] || 0) > 0),
    [counts],
  );
  const mixedTypes = typeKeys.length > 1;
  const chipCounts = { all: counts?.total ?? 0, sent: counts?.sent ?? 0, failed: counts?.failed ?? 0 };

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await DataAccessor.getSendLog({ zaloId, opts: { ...filterOpts(), limit: EXPORT_LIMIT } });
      const rows = (res?.success ? res.logs || [] : []) as SendLogRow[];
      if (rows.length === 0) return;
      const headers = ['ID', tr('Người nhận'), tr('SĐT'), 'UID', tr('Loại liên hệ'), tr('Nội dung'), tr('Loại gửi'), tr('Trạng thái'), tr('Lỗi'), tr('Thời gian')];
      const fmtTime = (ts: number) => ts
        ? new Date(ts).toLocaleString(appLocale(), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
        : '';
      const lines = rows.map(log => [
        log.id,
        escapeCSV(log.display_name || log.contact_id),
        escapeCSV(log.phone ? formatPhone(log.phone) : ''),
        escapeCSV(log.contact_id),
        log.contact_type === 'group' ? tr('Nhóm') : tr('Người dùng'),
        escapeCSV(log.message),
        sendTypeLabel(log.send_type),
        log.status === 'sent' ? tr('Đã gửi') : tr('Lỗi'),
        escapeCSV(log.error || ''),
        escapeCSV(fmtTime(log.sent_at)),
      ].join(','));
      const csv = [headers.join(','), ...lines].join('\r\n');
      const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `log_gui_chien_dich_${campaignId}_${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  const loadMore = () => {
    const next = limit + LOG_PAGE;
    setLimit(next);
    void load(next);
  };
  const canLoadMore = ready && logs.length >= limit;
  const typeOptions: Array<{ value: TypeFilter; label: string }> = [
    { value: 'all', label: tr('Tất cả loại') },
    ...typeKeys.map(t => ({ value: t as TypeFilter, label: sendTypeLabel(t) })),
  ];

  const options: Array<{ value: LogFilter; label: string }> = [
    { value: 'all', label: tr('Tất cả') },
    { value: 'sent', label: tr('Đã gửi') },
    { value: 'failed', label: tr('Lỗi') },
  ];

  const renderBody = () => {
    if (!ready) {
      if (loadError && !loading) {
        return (
          <EmptyState compact icon={<AlertIcon className="h-6 w-6" />} title={tr('Không tải được log gửi tin')}
            action={<Button variant="outline" size="sm" leftIcon={<RefreshIcon className="h-4 w-4" />} onClick={() => { void load(); }}>{tr('Thử lại')}</Button>} />
        );
      }
      return (
        <div className="space-y-1 p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 py-1.5">
              <div className="h-8 w-8 shrink-0 animate-pulse rounded-full bg-muted" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
                <div className="h-2.5 w-2/3 animate-pulse rounded bg-muted" />
              </div>
              <div className="h-5 w-14 animate-pulse rounded-md bg-muted" />
            </div>
          ))}
        </div>
      );
    }
    if (logs.length === 0 && (counts?.total ?? 0) === 0) {
      return <EmptyState icon={<ChartIcon className="h-6 w-6" />} title={tr('Chưa có tin nào được gửi')} />;
    }
    if (logs.length === 0) {
      return <EmptyState compact icon={<SearchIcon className="h-6 w-6" />} title={tr('Không có kết quả phù hợp')} description={tr('Thử từ khoá hoặc bộ lọc khác.')} />;
    }
    return (
      <>
        <ul className="divide-y divide-border/60">
          {logs.map(log => (
            <LogRow key={log.id} log={log} avatar={avatars.get(String(log.contact_id))} showType={mixedTypes} onOpen={setDetail} />
          ))}
        </ul>
        {canLoadMore && (
          <div className="flex justify-center border-t border-border/60 py-3">
            <Button variant="ghost" size="sm" loading={loading} onClick={loadMore}>{tr('Tải thêm')}</Button>
          </div>
        )}
      </>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-2 border-b border-border px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-40 max-w-80 flex-1">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle-foreground" />
            <Input value={query} onChange={e => setQuery(e.target.value)} placeholder={tr('Tìm tên, SĐT, nội dung...')}
              className="h-8 min-w-0 pl-8 text-13" />
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={exporting || chipCounts.all === 0}
              leftIcon={<DownloadIcon className="h-3.5 w-3.5" />}
              onClick={() => { void exportCsv(); }}>
              {tr('Xuất CSV')}
            </Button>
            <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={loading}
              leftIcon={<RefreshIcon className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />}
              onClick={() => { void load(); }}>
              {tr('Làm mới')}
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {options.map(option => {
            const active = filter === option.value;
            return (
              <button key={option.value} type="button" onClick={() => setFilter(option.value)} aria-pressed={active}
                className={cn('press',
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
                  active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}>
                {option.label}
                <span className={cn('tabular-nums', active ? 'text-primary/80' : 'text-subtle-foreground')}>
                  {chipCounts[option.value].toLocaleString(appLocale())}
                </span>
              </button>
            );
          })}
          {mixedTypes && (
            <Select controlSize="sm" value={typeFilter} onChange={e => setTypeFilter(e.target.value as TypeFilter)} wrapperClassName="ml-1 shrink-0">
              {typeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </Select>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{renderBody()}</div>
      {detail && <SendLogDetailDialog log={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}
