/**
 * The items of a bot's menu: the name customers read, its /command and what the bot answers. The first line is "Khách bấm
 * Bắt đầu" (sent by Telegram itself), shown while /start is not an item of the menu. Click a row to edit it; drag it by any
 * part, or use ↑ ↓, to change the order.
 */
import React, { useState } from 'react';
import { cn } from '@/lib/cn';
import { AlertIcon, ChevronDownIcon, ChevronUpIcon, PlayIcon, TrashIcon } from '@/components/common/icons';
import { GripGlyph } from '@/components/chat/composer/toolbar/composerTools';
import type { RowAnswer } from '@/lib/telegram/botMenuAnswers';
import { START_COMMAND } from '@/lib/telegram/botMenuDraft';
import { NAME_TOKEN } from '@/lib/workflow/botMenuWorkflow';
import { tr } from '../../../../../shared/i18n';

/** Drag data type of a row: files and other drags are not taken. */
const DRAG_TYPE = 'application/x-deplao-bot-menu';

export interface MenuRowView {
  id: string;
  title: string;
  command: string;
  /** null = the workflows are not loaded yet. */
  answer: RowAnswer | null;
}

/** The icon carries the warning colour: small text in that colour is hard to read on the light theme. */
const Problem = ({ title, children }: { title?: string; children: React.ReactNode }) => (
  <span className="flex min-w-0 items-center gap-1.5 text-foreground/80" title={title}>
    <AlertIcon className="size-3.5 flex-shrink-0 text-warning" /><span className="truncate">{children}</span>
  </span>
);

/** Second line of a row: the text the bot sends, the workflow that runs, or a warning when nothing (or too much) answers. */
export function AnswerLine({ value }: { value: RowAnswer | null }) {
  if (!value) return <span aria-hidden="true" className="my-1 h-2.5 w-40 max-w-full animate-pulse rounded bg-muted" />;
  const { answer, twice } = value;
  if (twice.length) {
    const names = twice.map((name) => name || tr('câu trả lời ở đây')).join(', ');
    return <Problem title={names}>{tr('Khách nhận {{count}} tin: {{names}}', { count: twice.length, names })}</Problem>;
  }
  if (answer.kind === 'none') return <Problem>{tr('Chưa có câu trả lời')}</Problem>;
  if (answer.kind === 'text') {
    const text = answer.text.split(NAME_TOKEN).join(tr('[tên khách]')).replace(/\s+/g, ' ');
    return <span className="truncate text-muted-foreground">{text}</span>;
  }
  const { name, enabled, limited } = answer.handler;
  if (!enabled) return <Problem>{tr('Workflow “{{name}}” đang tắt', { name })}</Problem>;
  return (
    <span className="truncate text-muted-foreground">
      {limited ? tr('Workflow “{{name}}” chỉ trả lời một số khách', { name }) : tr('Chạy workflow “{{name}}”', { name })}
    </span>
  );
}

function RowButton({ title, onClick, disabled, danger, children }: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button type="button" title={title} aria-label={title} disabled={disabled} onClick={onClick}
      className={cn(
        'press-sm flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none',
        'focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-default disabled:opacity-30',
        danger ? 'hover:bg-destructive/10 hover:text-destructive' : 'hover:bg-accent hover:text-foreground',
      )}>
      {children}
    </button>
  );
}

/** The part of a row that opens its form. */
function RowBody({ title, command, answer, onOpen }: Omit<MenuRowView, 'id'> & { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen}
      className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg py-3 pr-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
      <span className="flex w-full min-w-0 items-baseline gap-2">
        <span className="max-w-full flex-shrink-0 truncate text-sm font-medium text-foreground">{title}</span>
        <span className="min-w-0 truncate text-13 text-subtle-foreground">/{command}</span>
      </span>
      <span className="flex w-full min-w-0 text-13"><AnswerLine value={answer} /></span>
    </button>
  );
}

export default function BotMenuRows({ start, rows, disabled, onOpenStart, onOpen, onMove, onRemove }: {
  /** Answer to "Bắt đầu"; undefined while /start is an item of the menu. */
  start?: RowAnswer | null;
  rows: MenuRowView[];
  /** Being saved: nothing moves. */
  disabled?: boolean;
  onOpenStart: () => void;
  onOpen: (id: string) => void;
  /** `index` is counted without the row that moves. */
  onMove: (id: string, index: number) => void;
  onRemove: (id: string) => void;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  /** Row the dragged one goes in front of; rows.length = the end. */
  const [dropAt, setDropAt] = useState<number | null>(null);

  const endDrag = () => { setDragId(null); setDropAt(null); };
  const over = (event: React.DragEvent, index: number) => {
    if (!dragId) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    setDropAt(index);
  };
  const drop = (event: React.DragEvent) => {
    if (!dragId) return;
    event.preventDefault();
    event.stopPropagation();
    const from = rows.findIndex((row) => row.id === dragId);
    if (dropAt !== null && from >= 0) onMove(dragId, dropAt > from ? dropAt - 1 : dropAt);
    endDrag();
  };

  return (
    <ul className="divide-y divide-border/60 rounded-xl border border-border/60" onDrop={drop}>
      {start !== undefined && (
        <li className="flex items-center rounded-t-[0.6875rem] last:rounded-b-[0.6875rem] hover:bg-muted">
          <span aria-hidden="true" className="flex w-10 flex-shrink-0 justify-center text-subtle-foreground"><PlayIcon className="size-3.5" /></span>
          <RowBody title={tr('Khách bấm “Bắt đầu”')} command={START_COMMAND} answer={start} onOpen={onOpenStart} />
        </li>
      )}
      {rows.map((row, index) => (
        <li key={row.id} draggable={!disabled}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = 'move';
            try { event.dataTransfer.setData(DRAG_TYPE, row.id); } catch { /* some drags refuse custom types */ }
            setDragId(row.id);
          }}
          onDragEnd={endDrag}
          onDragOver={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            over(event, event.clientY > box.top + box.height / 2 ? index + 1 : index);
          }}
          className={cn(
            'group relative flex items-center first:rounded-t-[0.6875rem] last:rounded-b-[0.6875rem] hover:bg-muted has-[:focus-visible]:bg-muted',
            dragId === row.id && 'opacity-40',
          )}>
          {dragId && dropAt === index && <span aria-hidden="true" className="pointer-events-none absolute inset-x-2 -top-px h-0.5 rounded-full bg-primary" />}
          {dragId && dropAt === rows.length && index === rows.length - 1 && (
            <span aria-hidden="true" className="pointer-events-none absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary" />
          )}
          <span aria-hidden="true" title={tr('Kéo để đổi thứ tự')}
            className="flex w-10 flex-shrink-0 cursor-grab justify-center self-stretch py-3 text-subtle-foreground active:cursor-grabbing">
            <GripGlyph size={14} className="self-center" />
          </span>
          <RowBody title={row.title} command={row.command} answer={row.answer} onOpen={() => onOpen(row.id)} />
          {/* Over the end of the text, only while the row is hovered or used by keyboard: the text has the full width otherwise */}
          <span className={cn(
            'pointer-events-none absolute inset-y-1 right-1 flex items-center rounded-lg bg-muted opacity-0 [&>button]:pointer-events-auto',
            'group-hover:opacity-100 group-has-[:focus-visible]:opacity-100',
            "before:absolute before:inset-y-0 before:right-full before:w-8 before:bg-gradient-to-l before:from-muted before:to-transparent before:content-['']",
          )}>
            {rows.length > 1 && (
              <>
                <RowButton title={tr('Lên trên')} disabled={index === 0} onClick={() => onMove(row.id, index - 1)}>
                  <ChevronUpIcon className="size-4" />
                </RowButton>
                <RowButton title={tr('Xuống dưới')} disabled={index === rows.length - 1} onClick={() => onMove(row.id, index + 1)}>
                  <ChevronDownIcon className="size-4" />
                </RowButton>
              </>
            )}
            <RowButton title={tr('Xoá khỏi menu')} danger onClick={() => onRemove(row.id)}>
              <TrashIcon className="size-4" />
            </RowButton>
          </span>
        </li>
      ))}
    </ul>
  );
}
