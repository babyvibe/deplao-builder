import React, { useEffect, useRef, useState } from 'react';
import { Badge, Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { CheckIcon, CopyIcon } from '@/components/common/icons';
import { formatPhone } from '@/lib/contacts/phoneUtils';
import { StyledLogText } from '../campaigns/CampaignParts';
import { tr, appLocale } from '../../../../shared/i18n';

/** One row of crm_send_log as returned by getSendLog. */
export interface SendLogEntry {
  id: number | string;
  owner_zalo_id?: string;
  channel?: string;
  contact_id: string;
  display_name?: string;
  phone?: string;
  contact_type?: string;
  campaign_id?: number | null;
  message?: string;
  sent_at: number;
  status: string;
  error?: string;
  send_type?: string;
  data_request?: string;
  data_response?: string;
}

export function sendTypeText(type?: string): string {
  if (type === 'friend_request') return tr('Kết bạn');
  if (type === 'invite_to_group') return tr('Mời nhóm');
  return tr('Tin nhắn');
}

/** Pretty-print JSON when possible, otherwise show the raw text. */
function formatJson(raw: string | undefined): string {
  if (!raw?.trim()) return '';
  try { return JSON.stringify(JSON.parse(raw), null, 2); }
  catch { return raw; }
}

function formatTime(ts: number): string {
  return ts
    ? new Date(ts).toLocaleString(appLocale(), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '-';
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 2000);
    } catch { /* clipboard unavailable */ }
  };
  return (
    <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={!text}
      leftIcon={done ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      onClick={() => { void copy(); }}>
      {done ? tr('Đã sao chép') : tr('Sao chép')}
    </Button>
  );
}

function Block({ label, text, mono, children }: { label: string; text: string; mono?: boolean; children?: React.ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h4 className="text-13 font-medium text-foreground">{label}</h4>
        <CopyButton text={text} />
      </div>
      <pre className={`max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-foreground ${mono ? 'font-mono' : 'font-sans'}`}>
        {text ? (children ?? text) : tr('(trống)')}
      </pre>
    </section>
  );
}

interface SendLogDetailDialogProps {
  log: SendLogEntry;
  onClose: () => void;
}

export default function SendLogDetailDialog({ log, onClose }: SendLogDetailDialogProps) {
  const failed = log.status === 'failed';
  const name = log.display_name || log.contact_id;
  const phone = log.phone ? formatPhone(log.phone) : '';
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="lg">
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{tr('Chi tiết gửi tin #{{id}}', { id: log.id })}</DialogTitle>
          <DialogDescription>{tr('Request và response của lần gửi này')}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>

      <DialogBody className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge size="md" variant={failed ? 'destructive' : 'success'} dot>{failed ? tr('Lỗi') : tr('Đã gửi')}</Badge>
          <Badge size="md" variant="outline" className="font-normal text-muted-foreground">{sendTypeText(log.send_type)}</Badge>
          <span className="text-xs tabular-nums text-muted-foreground">{formatTime(log.sent_at)}</span>
        </div>

        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-13">
          <dt className="text-muted-foreground">{tr('Người nhận')}</dt>
          <dd className="min-w-0 break-words text-foreground">{name}</dd>
          {phone && (<>
            <dt className="text-muted-foreground">{tr('SĐT')}</dt>
            <dd className="min-w-0 font-mono text-foreground">{phone}</dd>
          </>)}
          <dt className="text-muted-foreground">UID</dt>
          <dd className="min-w-0 break-all font-mono text-foreground">{log.contact_id}</dd>
          {log.error && (<>
            <dt className="text-muted-foreground">{tr('Lỗi')}</dt>
            <dd className="min-w-0 break-words text-destructive">{log.error}</dd>
          </>)}
        </dl>

        <Block label={tr('Nội dung gửi')} text={log.message || ''}><StyledLogText log={log} /></Block>
        <Block label={tr('Data Request')} text={formatJson(log.data_request)} mono />
        <Block label={tr('Data Response')} text={formatJson(log.data_response)} mono />
      </DialogBody>

      <DialogFooter>
        <Button variant="secondary" className="w-full" onClick={onClose}>{tr('Đóng')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
