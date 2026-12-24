/**
 * One item of a bot's menu: the name customers read, its /command (made from the name, "Đổi" to type another one) and what
 * the bot answers. When a workflow answers the command already, the form says which one instead of asking for a second text.
 * Also the answer to "Bắt đầu" (`kind: 'start'`), which is not an item of the menu.
 * The form only changes the unsaved edit: the page has the button that writes to Telegram.
 */
import React, { useId, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, Input, LimitCounter, Textarea } from '@/components/ui';
import { ExternalLinkIcon, LightningIcon, PlusIcon } from '@/components/common/icons';
import { START_COMMAND, upsertRow, type BotMenuDraft } from '@/lib/telegram/botMenuDraft';
import { replyField, rowHandlers, startRow, typedReply } from '@/lib/telegram/botMenuAnswers';
import { menuWorkflow, NAME_TOKEN, type BotWorkflow, type CommandHandler } from '@/lib/workflow/botMenuWorkflow';
import {
  BOT_COMMAND_TITLE_MAX, cleanCommand, commandFromTitle, commandProblem,
} from '../../../../../shared/telegram/botMenu';
import { tr } from '../../../../../shared/i18n';

/** Longest text message Telegram takes. */
const REPLY_MAX = 4096;

export type CommandFormTarget = { kind: 'start' } | { kind: 'row'; id: string } | { kind: 'new'; command?: string };

/** The answer lives in a workflow: which one, and the way there. */
function WorkflowNote({ children, workflowId, onOpenWorkflow }: {
  children: React.ReactNode;
  workflowId: string;
  onOpenWorkflow?: (workflowId: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted px-4 py-3">
      <LightningIcon className="size-4 flex-shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-[1_1_12rem] text-13 leading-relaxed text-foreground">{children}</p>
      {onOpenWorkflow && (
        <Button variant="outline" size="sm" onClick={() => onOpenWorkflow(workflowId)} rightIcon={<ExternalLinkIcon className="size-3.5" />}>
          {tr('Mở workflow')}
        </Button>
      )}
    </div>
  );
}

/** What another workflow does with the item, next to the text typed here. */
function partnerText({ name, enabled, limited }: CommandHandler, hasText: boolean): string {
  if (!enabled) return tr('Workflow “{{name}}” cũng nhận mục này nhưng đang tắt. Khi bật nó, hãy để trống câu trên.', { name });
  if (limited) return tr('Workflow “{{name}}” trả lời riêng một số khách.', { name });
  return hasText
    ? tr('Workflow “{{name}}” cũng trả lời mục này nên khách nhận 2 tin. Để trống câu trên nếu không cần.', { name })
    : tr('Workflow “{{name}}” trả lời khi khách bấm mục này.', { name });
}

export default function BotMenuCommandDialog({ target, draft, accountId, workflows, lockedWorkflowId, onSubmit, onOpenWorkflow, onClose }: {
  target: CommandFormTarget;
  draft: BotMenuDraft;
  accountId: string;
  /** null = not loaded yet. */
  workflows: BotWorkflow[] | null;
  /** Workflow open in the editor: its answers are edited there. */
  lockedWorkflowId?: string;
  onSubmit: (change: (draft: BotMenuDraft) => BotMenuDraft) => void;
  /** Leaves for the workflow editor; undefined = no such button. */
  onOpenWorkflow?: (workflowId: string) => void;
  onClose: () => void;
}) {
  const row = target.kind === 'row' ? draft.rows.find((item) => item.id === target.id) : undefined;
  const isStart = target.kind === 'start';
  const taken = draft.rows.filter((item) => item !== row).map((item) => item.command);

  const [title, setTitle] = useState(row?.title ?? '');
  /** Typed (or given) command; null = follows the name. */
  const [ownCommand, setOwnCommand] = useState<string | null>(row?.command ?? (target.kind === 'new' && target.command ? target.command : null));
  const [commandOpen, setCommandOpen] = useState(false);
  /** Typed answer; undefined = not touched. */
  const [typed, setTyped] = useState<string | undefined>(isStart ? draft.startReply : row?.reply);
  const [touched, setTouched] = useState(false);
  const [errors, setErrors] = useState<{ title?: string; command?: string; reply?: string }>({});

  const ids = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const commandRef = useRef<HTMLInputElement>(null);
  const replyRef = useRef<HTMLTextAreaElement>(null);

  const command = isStart ? START_COMMAND : ownCommand === null ? commandFromTitle(title, taken) : cleanCommand(ownCommand);
  // Who answers, as if the new command was in the menu already
  const edited = row ? { ...draft, rows: draft.rows.map((item) => (item === row ? { ...item, command } : item)) } : draft;
  const handlers = workflows && command
    ? rowHandlers(workflows, accountId, edited, isStart ? startRow(draft) ?? { command, origin: null } : { command, origin: row?.origin ?? null })
    : [];
  const field = replyField(handlers, typed);
  const { text: reply, extended, menu, other } = field;
  /** The workflow with the answers is open in the editor: it has the last word. */
  const locked = !!lockedWorkflowId && !!workflows && menuWorkflow(workflows, accountId)?.id === lockedWorkflowId;
  const openHandler = lockedWorkflowId ? handlers.find((handler) => handler.workflowId === lockedWorkflowId) : undefined;
  /** Opened from the command trigger of a workflow: the answer is being built there, so no text is asked for here. */
  const fromTrigger = target.kind === 'new' && !!lockedWorkflowId && !!target.command && command === target.command && !openHandler?.limited;
  const canType = !!workflows && !locked && !fromTrigger && field.mode === 'type';

  const checkTitle = (): string => {
    const text = title.trim();
    if (!text) return tr('Nhập tên khách sẽ thấy');
    return text.length > BOT_COMMAND_TITLE_MAX ? tr('Tên dài tối đa {{max}} ký tự', { max: BOT_COMMAND_TITLE_MAX }) : '';
  };
  /** A command that is on Telegram already is fine as it is, even one this form would not make. */
  const checkCommand = (): string => (row && command === row.command ? '' : commandProblem(command, taken) ?? '');
  const checkReply = (): string => {
    if (!canType) return '';
    if (extended && !reply.trim()) return tr('Tin này còn có nút hoặc bước sau trong workflow nên không để trống được');
    return reply.length > REPLY_MAX ? tr('Câu trả lời dài tối đa {{max}} ký tự', { max: REPLY_MAX }) : '';
  };

  const submit = (event?: React.FormEvent) => {
    event?.preventDefault();
    const found = isStart
      ? { reply: checkReply() }
      : { title: checkTitle(), command: title.trim() || ownCommand !== null ? checkCommand() : '', reply: checkReply() };
    setErrors(found);
    if (found.title) { titleRef.current?.focus(); return; }
    if (found.command) {
      setCommandOpen(true);
      if (ownCommand === null) setOwnCommand(command);
      requestAnimationFrame(() => commandRef.current?.focus());
      return;
    }
    if (found.reply) { replyRef.current?.focus(); return; }
    const answer = canType ? typedReply(field, typed, isStart ? draft.startReply : row?.reply) : undefined;
    if (isStart) onSubmit((current) => (answer === undefined ? current : { ...current, startReply: answer }));
    else {
      onSubmit((current) => upsertRow(current, {
        // The item can be gone by now (another program changed the menu while the form was open)
        id: row && current.rows.some((item) => item.id === row.id) ? row.id : null,
        command, title: title.trim(), reply: answer,
      }, uuidv4));
    }
    onClose();
  };

  const insertName = () => {
    const box = replyRef.current;
    const from = box?.selectionStart ?? reply.length;
    const to = box?.selectionEnd ?? reply.length;
    setTyped(reply.slice(0, from) + NAME_TOKEN + reply.slice(to));
    setTouched(true);
    requestAnimationFrame(() => {
      box?.focus();
      box?.setSelectionRange(from + NAME_TOKEN.length, from + NAME_TOKEN.length);
    });
  };

  const heading = isStart ? tr('Khách bấm “Bắt đầu”') : row ? tr('Sửa mục trong menu') : tr('Thêm mục vào menu');

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size="md" dirty={touched}>
      <form onSubmit={submit} noValidate className="contents">
        <DialogHeader>
          <div className="min-w-0">
            <DialogTitle>{heading}</DialogTitle>
            {isStart && <DialogDescription>{tr('Lần đầu mở bot, khách phải bấm nút này mới nhắn được. Bot chào lại bằng câu dưới đây.')}</DialogDescription>}
          </div>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          {!isStart && (
            <FormField label={tr('Tên khách thấy')} htmlFor={`${ids}-title`} error={errors.title}>
              <Input ref={titleRef} id={`${ids}-title`} value={title} autoComplete="off" autoFocus={!row}
                placeholder={tr('VD: Bảng giá')}
                onChange={(event) => { setTitle(event.target.value); setTouched(true); setErrors((all) => ({ ...all, title: '' })); }}
                onBlur={() => { if (title.trim() || errors.title) setErrors((all) => ({ ...all, title: checkTitle() })); }} />
              {!commandOpen && command && (
                <p className="flex min-w-0 items-center gap-2 text-13 text-muted-foreground">
                  <span className="truncate">{tr('Lệnh: /{{command}}', { command })}</span>
                  <Button variant="link" className="flex-shrink-0 text-13"
                    onClick={() => { setOwnCommand(command); setCommandOpen(true); requestAnimationFrame(() => commandRef.current?.select()); }}>
                    {tr('Đổi')}
                  </Button>
                </p>
              )}
            </FormField>
          )}

          {!isStart && commandOpen && (
            <FormField label={tr('Lệnh')} htmlFor={`${ids}-command`} error={errors.command}
              hint={tr('Chữ thường không dấu, số và dấu _. Khách cũng gõ được lệnh này trong khung chat.')}>
              <Input ref={commandRef} id={`${ids}-command`} value={ownCommand ?? ''} leftIcon={<span className="text-sm">/</span>}
                autoComplete="off" spellCheck={false} autoCapitalize="none"
                onChange={(event) => { setOwnCommand(event.target.value); setTouched(true); setErrors((all) => ({ ...all, command: '' })); }}
                onBlur={() => {
                  if (!ownCommand?.trim() && !errors.command) return;
                  setOwnCommand(command);
                  setErrors((all) => ({ ...all, command: checkCommand() }));
                }} />
            </FormField>
          )}

          {!workflows ? (
            <div aria-hidden="true" className="h-24 animate-pulse rounded-lg bg-muted" />
          ) : locked ? (
            <WorkflowNote workflowId={lockedWorkflowId!}>{tr('Câu trả lời nằm trong workflow đang mở. Sửa ngay trong đó.')}</WorkflowNote>
          ) : fromTrigger ? (
            <WorkflowNote workflowId={lockedWorkflowId!}>
              {!openHandler ? tr('Workflow đang mở sẽ trả lời mục này. Nhớ nối bước gửi tin vào sau khối lệnh.')
                : openHandler.enabled ? partnerText(openHandler, false)
                  : tr('Workflow “{{name}}” sẽ trả lời mục này khi bạn bật nó lên.', { name: openHandler.name })}
            </WorkflowNote>
          ) : field.mode === 'steps' && menu ? (
            <WorkflowNote workflowId={menu.workflowId} onOpenWorkflow={onOpenWorkflow}>
              {tr('Mục này chạy các bước trong workflow “{{name}}”.', { name: menu.name })}
            </WorkflowNote>
          ) : (
            <>
              {canType && (
                <FormField label={tr('Câu trả lời')} htmlFor={`${ids}-reply`} error={errors.reply}
                  hint={tr('Bot gửi ngay khi khách bấm. Ctrl + Enter để xong.')}>
                  <Textarea ref={replyRef} id={`${ids}-reply`} value={reply} invalid={reply.length > REPLY_MAX} autoResize maxRows={10} autoFocus={isStart || !!row}
                    placeholder={isStart ? tr('VD: Chào bạn, shop có thể giúp gì? Bấm Menu để xem bảng giá.') : tr('VD: Áo thun 120k, quần jean 350k. Bạn cần mẫu nào ạ?')}
                    onChange={(event) => { setTyped(event.target.value); setTouched(true); setErrors((all) => ({ ...all, reply: '' })); }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
                    }} />
                  <span className="flex items-center justify-between gap-3">
                    <button type="button" onClick={insertName} title={tr('Chèn tên của khách vào chỗ con trỏ')}
                      className="press inline-flex h-7 items-center gap-1 rounded-md bg-muted px-2.5 text-13 text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary">
                      <PlusIcon className="size-3.5 text-muted-foreground" />{tr('Tên khách')}
                    </button>
                    <LimitCounter length={reply.length} limit={REPLY_MAX} className="self-center" />
                  </span>
                </FormField>
              )}
              {extended && menu && (
                <WorkflowNote workflowId={menu.workflowId} onOpenWorkflow={onOpenWorkflow}>
                  {tr('Tin này còn có nút hoặc bước sau, sửa phần đó trong workflow “{{name}}”.', { name: menu.name })}
                </WorkflowNote>
              )}
              {other && (
                <WorkflowNote workflowId={other.workflowId} onOpenWorkflow={onOpenWorkflow}>
                  {partnerText(other, !!reply.trim())}
                </WorkflowNote>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
          <Button type="submit">{target.kind === 'new' ? tr('Thêm vào menu') : tr('Xong')}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
