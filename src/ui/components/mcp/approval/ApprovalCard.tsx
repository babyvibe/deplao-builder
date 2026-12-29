/**
 * One send-approval card (docs/mcp/design.md 6.4): who wants to send (agent + time), to whom (picture, name, group mark),
 * from which account (picture + channel badge), the message in a field the person can edit, the attached files, and the
 * buttons: "Từ chối" (grey, left; asks for an optional reason right inside the card) and "Gửi" (primary).
 *
 * Nothing here takes focus by itself (the person may be typing somewhere else). Ctrl/Cmd+Enter in the text sends.
 * While an answer is on its way the buttons keep their labels and the pressed one shows the spinner. A card whose request
 * closed shows why; a send that failed after approval keeps its reason and a "Đóng" button, with no second try.
 * The state of the whole list lives in approvalModel.ts; this file only draws one entry.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Badge, Button, FormField, Input, Textarea } from '@/components/ui';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import { ReplyIcon } from '@/components/common/icons';
import { useAccountStore } from '@/store/accounts/accountStore';
import { cn } from '@/lib/cn';
import { trx } from '@/lib/i18n/trx';
import { getChannelLabel, resolveAccountChannel } from '../../../../configs/channels/channelConfig';
import { formatTime, tr } from '../../../../shared/i18n';
import type { McpApprovalDecision, McpApprovalView } from '../../../../shared/mcp/types';
import { AgentLogo } from '../McpUi';
import { AttachmentList, RecipientAvatar } from './ApprovalParts';
import { playEnter, playExit, useIsoLayoutEffect } from './approvalMotion';
import {
  buildApproveDecision,
  buildDeclineDecision,
  fallbackSender,
  isEmptyApproval,
  sendShortcutLabel,
  type ApprovalEntry,
} from './approvalModel';

export interface ApprovalCardProps {
  entry: ApprovalEntry;
  /** "Hết hạn sau 12 phút", worked out by the stack once a minute (so a card only redraws when the words change). */
  expiryText: string;
  onDecide: (decision: McpApprovalDecision) => void;
  /** "Đóng" on a card that cannot be answered any more. */
  onClose: (id: string) => void;
  onOpenThread: (view: McpApprovalView) => void;
  /** Starts with the reason field already open (as after pressing "Từ chối"), so that state can be drawn without a click. */
  defaultDeclining?: boolean;
}

function ApprovalCardImpl({ entry, expiryText, onDecide, onClose, onOpenThread, defaultDeclining = false }: ApprovalCardProps) {
  const { view, deciding, error, closed, leaving } = entry;
  const rootRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const declineRef = useRef<HTMLButtonElement>(null);
  const textId = useId();
  const noteId = useId();

  const [text, setText] = useState(view.text);
  const [textError, setTextError] = useState<string | null>(null);
  const [declining, setDeclining] = useState(defaultDeclining);
  const [note, setNote] = useState('');

  const storeAccount = useAccountStore((s) => s.accounts.find((a) => a.zalo_id === view.accountId || a.facebook_id === view.accountId));
  const sender = useMemo(() => storeAccount || fallbackSender(view), [storeAccount, view.accountId, view.accountName, view.channel]);
  const senderName = view.accountName || sender.full_name || view.accountId;
  const channelLabel = getChannelLabel(resolveAccountChannel(sender));

  // Enter from the top right, leave toward it. Reduced motion: fade only (approvalMotion.ts).
  useIsoLayoutEffect(() => {
    if (rootRef.current) playEnter(rootRef.current);
  }, []);
  useEffect(() => {
    if (leaving && rootRef.current) playExit(rootRef.current);
  }, [leaving]);

  // Back from the reason field: the pointer returns to the button that opened it.
  const wasDeclining = useRef(false);
  useEffect(() => {
    if (wasDeclining.current && !declining) declineRef.current?.focus();
    wasDeclining.current = declining;
  }, [declining]);

  const busy = deciding !== null;
  const locked = busy || closed !== null || leaving;
  const showReason = declining && closed === null;

  const approve = () => {
    if (locked) return;
    if (isEmptyApproval(view, text)) {
      // Validated on the click, not while typing (form-kit): the error sits under the field and the pointer goes there.
      setTextError(tr('Tin nhắn đang trống. Nhập nội dung trước khi gửi.'));
      textRef.current?.focus();
      return;
    }
    onDecide(buildApproveDecision(view, text));
  };

  const decline = () => {
    if (locked) return;
    onDecide(buildDeclineDecision(view, note));
  };

  const cancelDecline = () => {
    if (busy) return;
    setDeclining(false);
    setNote('');
  };

  const onTextKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
      event.preventDefault();
      approve();
    }
  };

  const onNoteKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      decline();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelDecline();
    }
  };

  return (
    <div
      ref={rootRef}
      data-approval-id={view.id}
      role="group"
      aria-label={tr('Yêu cầu gửi tin từ {{name}}', { name: view.connectionName })}
      style={{ transformOrigin: 'top right' }}
      className={cn(
        'flex shrink-0 flex-col gap-4 rounded-2xl border border-border bg-card p-5 text-foreground shadow-xl',
        leaving ? 'pointer-events-none' : 'pointer-events-auto',
      )}
    >
      {/* Who asks, and when */}
      <div className="flex min-w-0 items-center gap-2.5">
        <AgentLogo agentId={view.clientId} size={24} />
        <p className="min-w-0 flex-1 truncate text-sm text-foreground" title={view.connectionName}>
          {trx('<0>{{name}}</0> muốn gửi tin', { 0: <span className="font-semibold" />, name: view.connectionName })}
        </p>
        <span className="shrink-0 text-13 tabular-nums text-muted-foreground">{formatTime(view.createdAt)}</span>
      </div>

      {/* To whom, from which account */}
      <div className="flex min-w-0 items-center gap-3">
        <RecipientAvatar id={view.threadId} name={view.threadName} avatar={view.threadAvatar} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm font-semibold text-foreground" title={view.threadName}>{view.threadName}</span>
            {view.isGroup && <Badge className="shrink-0 text-13">{tr('Nhóm')}</Badge>}
            {view.isPublic && <Badge className="shrink-0 text-13">{tr('Bình luận công khai')}</Badge>}
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-2 text-13 text-muted-foreground">
            <AccountAvatar account={sender} size={24} />
            <span className="min-w-0 truncate" title={`${senderName} · ${channelLabel}`}>
              {tr('Từ: {{name}} · {{channel}}', { name: senderName, channel: channelLabel })}
            </span>
          </div>
        </div>
      </div>

      {view.replyToMessageId && (
        <p className="flex items-center gap-1.5 text-13 text-muted-foreground">
          <ReplyIcon className="size-3.5 shrink-0" />
          {tr('Gửi dưới dạng trả lời một tin nhắn trong hội thoại')}
        </p>
      )}

      {/* The message: editable until it is sent */}
      <FormField
        label={tr('Nội dung gửi đi (sửa được)')}
        htmlFor={textId}
        hint={closed ? undefined : tr('{{keys}} để gửi · {{expiry}}', { keys: sendShortcutLabel(), expiry: expiryText })}
        error={textError}
      >
        <Textarea
          ref={textRef}
          id={textId}
          name="message"
          value={text}
          rows={2}
          autoResize
          maxRows={6}
          readOnly={locked}
          placeholder={view.attachments.length > 0 ? tr('Chỉ gửi tệp, hoặc nhập thêm lời nhắn') : undefined}
          className="min-h-16"
          onChange={(event) => {
            setText(event.target.value);
            if (textError) setTextError(null);
          }}
          onKeyDown={onTextKeyDown}
        />
      </FormField>

      <AttachmentList attachments={view.attachments} />

      {closed && (
        <p
          role={closed.kind === 'failed' ? 'alert' : 'status'}
          className={cn(
            'rounded-lg px-3 py-2 text-13',
            closed.kind === 'failed' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground',
          )}
        >
          {closed.message}
        </p>
      )}
      {!closed && error && <p role="alert" className="text-13 text-destructive">{error}</p>}

      {showReason && (
        <FormField label={tr('Lý do (không bắt buộc)')} htmlFor={noteId} hint={tr('AI đọc được lý do này.')}>
          <Input
            id={noteId}
            name="note"
            type="text"
            autoComplete="off"
            autoFocus
            value={note}
            readOnly={locked}
            placeholder={tr('Ví dụ: Giá chưa đúng, hỏi lại giúp tôi')}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={onNoteKeyDown}
          />
        </FormField>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <Button variant="link" size="sm" className="shrink-0" onClick={() => onOpenThread(view)}>
          {tr('Mở hội thoại')}
          <span aria-hidden="true">{' ↗'}</span>
        </Button>
        {closed?.kind === 'failed' ? (
          <Button variant="secondary" onClick={() => onClose(view.id)}>{tr('Đóng')}</Button>
        ) : showReason ? (
          <div className="ml-auto flex items-center gap-2">
            <Button variant="secondary" disabled={locked} onClick={cancelDecline}>{tr('Quay lại')}</Button>
            <Button variant="destructive" loading={deciding === 'decline'} disabled={locked} onClick={decline}>{tr('Từ chối')}</Button>
          </div>
        ) : (
          <div className="ml-auto flex items-center gap-2">
            <Button ref={declineRef} variant="secondary" disabled={locked} onClick={() => setDeclining(true)}>{tr('Từ chối')}</Button>
            <Button loading={deciding === 'approve'} disabled={locked} onClick={approve}>{tr('Gửi')}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The stack redraws every 30 s for the clock; a card only redraws when its own entry or its expiry words change. */
const ApprovalCard = React.memo(ApprovalCardImpl);
export default ApprovalCard;
