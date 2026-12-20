/**
 * The approval card of a workflow run (run_workflow, docs/mcp/design.md 6.4): which agent asks and when, which workflow
 * (name, channel, what starts it, the accounts it works on, its description), its steps in run order with the workflow
 * editor's icons, the data the agent hands to it, a line saying the run is real, and the buttons "Từ chối" (grey, left;
 * asks for an optional reason right inside the card) and "Chạy" (primary).
 *
 * "Chạy" runs the workflow at once and the card waits for the end of the run: it goes away when every step went through,
 * or stays with what went wrong and a "Đóng" button, with no second try. Nothing here takes focus by itself.
 * The stack loads this file lazily: the workflow editor's node icons are not needed by the rest of the app at start.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, FormField, Input } from '@/components/ui';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import { ChannelLogo } from '@/components/common/avatars/ChannelBadge';
import { InfoIcon, LightningIcon } from '@/components/common/icons';
import { NodeIconTile } from '@/components/workflow/nodes/nodeVisuals';
import { getNodeLabel } from '@/components/workflow/nodes/workflowConfig';
import { useAccountStore } from '@/store/accounts/accountStore';
import { cn } from '@/lib/cn';
import { trx } from '@/lib/i18n/trx';
import { getChannelLabel, type Channel } from '../../../../configs/channels/channelConfig';
import { formatTime, tr } from '../../../../shared/i18n';
import type { McpApprovalDecision, McpApprovalView, McpApprovalWorkflowView } from '../../../../shared/mcp/types';
import { AgentLogo } from '../McpUi';
import { playEnter, playExit, useIsoLayoutEffect } from './approvalMotion';
import {
  buildDeclineDecision,
  hiddenStepCount,
  workflowChannel,
  workflowTriggerLabel,
  type ApprovalEntry,
  type SenderAccount,
} from './approvalModel';

/** Steps listed before "Xem thêm": the card sits on top of the app and has to stay short. */
const STEP_PREVIEW = 5;
/** Account pictures stacked before the count. */
const AVATAR_STACK = 3;

export interface WorkflowApprovalCardProps {
  entry: ApprovalEntry;
  /** "Hết hạn sau 12 phút", worked out by the stack once a minute (so a card only redraws when the words change). */
  expiryText: string;
  onDecide: (decision: McpApprovalDecision) => void;
  /** "Đóng" on a card that cannot be answered any more. */
  onClose: (id: string) => void;
  onOpenWorkflow: (workflowId: string) => void;
  /** Starts with the reason field already open (as after pressing "Từ chối"), so that state can be drawn without a click. */
  defaultDeclining?: boolean;
  /** Starts with every step listed (as after pressing "Xem thêm"). */
  defaultAllSteps?: boolean;
}

/** A request without its workflow part (an older main process) still draws, with what the request itself says. */
function workflowOf(view: McpApprovalView): McpApprovalWorkflowView {
  return view.workflow ?? {
    workflowId: '',
    name: '',
    description: '',
    trigger: 'manual',
    channel: view.channel,
    accountIds: [],
    steps: [],
    stepCount: 0,
    input: [],
    inputMore: 0,
  };
}

/** The accounts the workflow works on: pictures + name, a count, or every account of the channel. */
function WorkflowAccounts({ ids, channel }: { ids: string[]; channel: Channel }) {
  const all = useAccountStore((s) => s.accounts);
  const accounts = useMemo<SenderAccount[]>(
    () => ids.map((id) => all.find((a) => a.zalo_id === id || a.facebook_id === id) ?? { zalo_id: id, full_name: id, avatar_url: '', channel }),
    [all, ids, channel],
  );
  if (accounts.length === 0) {
    return <span className="min-w-0 truncate">{tr('Mọi tài khoản {{channel}}', { channel: getChannelLabel(channel) })}</span>;
  }
  const names = accounts.map((account) => account.full_name || account.zalo_id).join(', ');
  return (
    <span className="flex min-w-0 items-center gap-2" title={names}>
      {accounts.length === 1 ? (
        <AccountAvatar account={accounts[0]} size={24} />
      ) : (
        <span className="flex shrink-0 items-center">
          {accounts.slice(0, AVATAR_STACK).map((account, index) => (
            <AccountAvatar key={account.zalo_id} account={account} size={20} className={cn('ring-2 ring-card', index > 0 && '-ml-1.5')} />
          ))}
        </span>
      )}
      <span className="min-w-0 truncate">
        {accounts.length === 1 ? names : tr('{{count}} tài khoản', { count: accounts.length })}
      </span>
    </span>
  );
}

function WorkflowApprovalCardImpl({
  entry,
  expiryText,
  onDecide,
  onClose,
  onOpenWorkflow,
  defaultDeclining = false,
  defaultAllSteps = false,
}: WorkflowApprovalCardProps) {
  const { view, deciding, error, closed, leaving } = entry;
  const workflow = workflowOf(view);
  const rootRef = useRef<HTMLDivElement>(null);
  const declineRef = useRef<HTMLButtonElement>(null);
  const noteId = useId();
  const stepsId = useId();

  const [declining, setDeclining] = useState(defaultDeclining);
  const [note, setNote] = useState('');
  const [allSteps, setAllSteps] = useState(defaultAllSteps);

  const channel = workflowChannel(workflow.channel || view.channel);
  const channelLabel = getChannelLabel(channel);
  const name = workflow.name || tr('Workflow chưa đặt tên');
  const shownSteps = allSteps ? workflow.steps : workflow.steps.slice(0, STEP_PREVIEW);
  const foldedSteps = workflow.steps.length - shownSteps.length;
  const unlistedSteps = hiddenStepCount(workflow);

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
    onDecide({ id: view.id, approve: true });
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
      aria-label={tr('Yêu cầu chạy workflow từ {{name}}', { name: view.connectionName })}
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
          {trx('<0>{{name}}</0> muốn chạy workflow', { 0: <span className="font-semibold" />, name: view.connectionName })}
        </p>
        <span className="shrink-0 text-13 tabular-nums text-muted-foreground">{formatTime(view.createdAt)}</span>
      </div>

      {/* Which workflow, on which accounts */}
      <div className="flex min-w-0 flex-col gap-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <LightningIcon className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground" title={name}>{name}</p>
            <p className="mt-1 flex min-w-0 items-center gap-1.5 text-13 text-muted-foreground">
              <ChannelLogo channel={channel} size={16} />
              <span className="min-w-0 truncate">{`${channelLabel} · ${workflowTriggerLabel(workflow.trigger)}`}</span>
            </p>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-2 text-13 text-muted-foreground">
          <span className="shrink-0">{tr('Chạy trên:')}</span>
          <WorkflowAccounts ids={workflow.accountIds} channel={channel} />
        </div>
        {workflow.description && (
          <p className="line-clamp-2 break-words text-13 text-muted-foreground" title={workflow.description}>{workflow.description}</p>
        )}
      </div>

      {/* What it does, in run order */}
      {workflow.stepCount > 0 && (
        <div className="min-w-0">
          <p className="mb-2 text-13 font-medium text-foreground">{tr('Các bước ({{count}})', { count: workflow.stepCount })}</p>
          <ol id={stepsId} className="flex flex-col gap-1.5">
            {shownSteps.map((step, index) => {
              const label = step.label || getNodeLabel(step.type);
              return (
                <li key={`${index}:${step.type}`} className="flex min-w-0 items-center gap-2.5 text-sm text-foreground">
                  <NodeIconTile type={step.type} size="sm" />
                  <span className="min-w-0 truncate" title={label}>{label}</span>
                </li>
              );
            })}
          </ol>
          {foldedSteps > 0 && (
            <Button variant="link" size="sm" className="mt-1" aria-expanded={false} aria-controls={stepsId} onClick={() => setAllSteps(true)}>
              {tr('Xem thêm {{count}} bước', { count: foldedSteps })}
            </Button>
          )}
          {foldedSteps === 0 && unlistedSteps > 0 && (
            <p className="mt-1.5 text-13 text-muted-foreground">{tr('và {{count}} bước khác', { count: unlistedSteps })}</p>
          )}
        </div>
      )}

      {/* What the agent hands to the workflow */}
      {workflow.input.length > 0 && (
        <div className="min-w-0">
          <p className="mb-2 text-13 font-medium text-foreground">{tr('Dữ liệu AI gửi vào')}</p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg bg-muted px-3 py-2 text-13">
            {workflow.input.map((field) => (
              <React.Fragment key={field.key}>
                <dt className="max-w-[10rem] truncate font-mono text-muted-foreground" title={field.key}>{field.key}</dt>
                <dd className="line-clamp-2 min-w-0 break-words text-foreground" title={field.value}>{field.value || '""'}</dd>
              </React.Fragment>
            ))}
          </dl>
          {workflow.inputMore > 0 && (
            <p className="mt-1.5 text-13 text-muted-foreground">{tr('và {{count}} trường khác', { count: workflow.inputMore })}</p>
          )}
        </div>
      )}

      {!closed && (
        <p className="flex items-start gap-1.5 text-13 text-muted-foreground">
          <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>{`${tr('Chạy thật: tin gửi đi và dữ liệu thay đổi không hoàn tác được.')} ${expiryText}.`}</span>
        </p>
      )}

      {deciding === 'approve' && !closed && (
        <p role="status" className="rounded-lg bg-muted px-3 py-2 text-13 text-muted-foreground">
          {tr('Đang chạy workflow, thẻ tự đóng khi xong.')}
        </p>
      )}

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
            placeholder={tr('Ví dụ: Chưa chạy lúc này, để tôi kiểm tra đơn trước')}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={onNoteKeyDown}
          />
        </FormField>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        {workflow.workflowId ? (
          <Button variant="link" size="sm" className="shrink-0" onClick={() => onOpenWorkflow(workflow.workflowId)}>
            {tr('Mở workflow')}
            <span aria-hidden="true">{' ↗'}</span>
          </Button>
        ) : <span />}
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
            <Button loading={deciding === 'approve'} disabled={locked} onClick={approve}>{tr('Chạy')}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The stack redraws every 30 s for the clock; a card only redraws when its own entry or its expiry words change. */
const WorkflowApprovalCard = React.memo(WorkflowApprovalCardImpl);
export default WorkflowApprovalCard;
