/**
 * Composer toolbar settings (gear in the ⋯ menu): which tools stay on the row and in what order; a hidden tool moves
 * into the ⋯ menu, it never disappears. Drag a row (or use ↑ ↓) to sort, the eye moves a tool between the row and the
 * menu. Changes apply at once and stay on this machine (store/chat/composerToolbarStore).
 */
import React, { useState } from 'react';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { ChevronDownIcon, ChevronUpIcon, EyeIcon, EyeOffIcon, TrashIcon } from '@/components/common/icons';
import {
  moveComposerTool,
  stepComposerTool,
  toggleComposerTool,
  type ComposerToolbarLayout,
  type ComposerToolPlace,
} from '@/lib/chat/composer/composerToolbarLayout';
import { GripGlyph } from './composerTools';
import { tr } from '../../../../../shared/i18n';

export interface ToolbarSettingsTool {
  id: string;
  label: string;
  /** Integration name of a pinned shortcut, plugin name of a plugin button. */
  sublabel?: string;
  icon: React.ReactNode;
  /** Usable in the open conversation (others are listed dimmed, they show up where they apply). */
  available: boolean;
  /** Pinned integration shortcut: take the pin off. */
  onUnpin?: () => void;
}

/** Drag data type of a settings row (rows only accept this, never files). */
const DRAG_TYPE = 'application/x-deplao-composer-tool';

type DropPoint = { place: ComposerToolPlace; before: string | null };

function RowButton({ title, onClick, disabled, danger, className = '', children }: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-default ${
        danger ? 'text-muted-foreground hover:text-red-400 hover:bg-red-500/10' : 'text-muted-foreground hover:text-foreground hover:bg-muted'
      } ${className} press-sm`}
    >
      {children}
    </button>
  );
}

/** The two lists (row, ⋯ menu) with drag and drop; `onChange` gets the whole new layout. */
export function ComposerToolbarEditor({ layout, tools, onChange }: {
  layout: ComposerToolbarLayout;
  tools: ToolbarSettingsTool[];
  onChange: (layout: ComposerToolbarLayout) => void;
}) {
  const byId = new Map(tools.map(tool => [tool.id, tool]));
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<DropPoint | null>(null);

  const endDrag = () => {
    setDragId(null);
    setDropAt(null);
  };
  const pointTo = (point: DropPoint) => {
    setDropAt(prev => (prev && prev.place === point.place && prev.before === point.before ? prev : point));
  };
  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (dragId && dropAt) onChange(moveComposerTool(layout, dragId, dropAt.place, dropAt.before));
    endDrag();
  };

  const section = (place: ComposerToolPlace, title: string, empty: string) => {
    const ids = layout[place].filter(id => byId.has(id));
    const endMarker = dragId !== null && dropAt?.place === place && dropAt.before === null;
    return (
      <section>
        <h3 className="flex items-baseline gap-1.5 px-1 pb-1.5 text-xs font-semibold text-muted-foreground">
          {title}
          <span className="font-normal text-subtle-foreground tabular-nums">{ids.length}</span>
        </h3>
        <ul
          className="relative rounded-xl border border-border bg-muted/20 p-1 min-h-[2.75rem]"
          onDragOver={(e) => {
            if (!dragId) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            pointTo({ place, before: null });
          }}
          onDrop={drop}
        >
          {ids.length === 0 && <li className="px-3 py-2.5 text-xs text-muted-foreground">{empty}</li>}
          {ids.map((id, index) => {
            const tool = byId.get(id)!;
            const marker = dragId !== null && dropAt?.place === place && dropAt.before === id;
            const sublabel = tool.available
              ? tool.sublabel
              : [tool.sublabel, tr('Không dùng ở hội thoại này')].filter(Boolean).join(' · ');
            return (
              <li
                key={id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  try { e.dataTransfer.setData(DRAG_TYPE, id); } catch { /* some drags refuse custom types */ }
                  setDragId(id);
                }}
                onDragEnd={endDrag}
                onDragOver={(e) => {
                  if (!dragId) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  const rect = e.currentTarget.getBoundingClientRect();
                  const lowerHalf = e.clientY > rect.top + rect.height / 2;
                  pointTo({ place, before: lowerHalf ? (ids[index + 1] ?? null) : id });
                }}
                onDrop={drop}
                data-tool-id={id}
                className={`group relative flex items-center gap-2 rounded-lg py-1.5 pl-1 pr-1 cursor-grab active:cursor-grabbing hover:bg-muted/60 ${
                  dragId === id ? 'opacity-40' : ''
                }`}
              >
                {marker && <span className="pointer-events-none absolute -top-[0.1875rem] left-2 right-2 h-0.5 rounded-full bg-primary" />}
                <GripGlyph size={14} className="flex-shrink-0 text-subtle-foreground" />
                <span className={`flex w-5 flex-shrink-0 items-center justify-center ${tool.available ? 'text-muted-foreground' : 'text-subtle-foreground'}`}>
                  {tool.icon}
                </span>
                <span className={`min-w-0 flex-1 ${tool.available ? '' : 'opacity-60'}`}>
                  <span className="block truncate text-sm text-foreground">{tool.label}</span>
                  {sublabel && <span className="block truncate text-11 leading-tight text-muted-foreground">{sublabel}</span>}
                </span>
                <span className="flex flex-shrink-0 items-center">
                  <span className="flex items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    <RowButton
                      title={tr('Lên trên')}
                      disabled={index === 0}
                      onClick={() => onChange(stepComposerTool(layout, id, -1))}
                    >
                      <ChevronUpIcon className="w-3.5 h-3.5" />
                    </RowButton>
                    <RowButton
                      title={tr('Xuống dưới')}
                      disabled={index === ids.length - 1}
                      onClick={() => onChange(stepComposerTool(layout, id, 1))}
                    >
                      <ChevronDownIcon className="w-3.5 h-3.5" />
                    </RowButton>
                  </span>
                  {tool.onUnpin && (
                    <RowButton title={tr('Bỏ ghim')} danger onClick={tool.onUnpin}>
                      <TrashIcon className="w-3.5 h-3.5" />
                    </RowButton>
                  )}
                  <RowButton
                    title={place === 'bar' ? tr('Ẩn vào nút ⋯') : tr('Hiện trên thanh công cụ')}
                    onClick={() => onChange(toggleComposerTool(layout, id))}
                  >
                    {place === 'bar' ? <EyeIcon className="w-4 h-4" /> : <EyeOffIcon className="w-4 h-4" />}
                  </RowButton>
                </span>
              </li>
            );
          })}
          {endMarker && ids.length > 0 && <li aria-hidden="true" className="pointer-events-none mx-2 h-0.5 rounded-full bg-primary" />}
        </ul>
      </section>
    );
  };

  return (
    <div className="space-y-4">
      {section('bar', tr('Trên thanh công cụ'), tr('Kéo nút vào đây để hiện trên thanh công cụ.'))}
      {section('more', tr('Trong nút ⋯'), tr('Chưa ẩn nút nào.'))}
    </div>
  );
}

/**
 * Drags inside the dialog stay inside it: React events from a portal still bubble to the chat window, whose file drop
 * would take them (overlay, "send these files"). Only the settings rows accept a drop; elsewhere it is refused.
 */
function stopForeignDrag(e: React.DragEvent) {
  e.stopPropagation();
  if (!e.defaultPrevented) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'none';
  }
}

export default function ComposerToolbarSettings({ open, layout, tools, customized, onChange, onReset, onClose }: {
  open: boolean;
  layout: ComposerToolbarLayout;
  tools: ToolbarSettingsTool[];
  /** The user has a layout of their own (the reset button is enabled). */
  customized: boolean;
  onChange: (layout: ComposerToolbarLayout) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  return (
    <div
      className="contents"
      onDragEnter={stopForeignDrag}
      onDragOver={stopForeignDrag}
      onDragLeave={e => e.stopPropagation()}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }} size="md">
        <DialogHeader>
          <div className="min-w-0">
            <DialogTitle>{tr('Tuỳ chỉnh thanh công cụ')}</DialogTitle>
            <DialogDescription>{tr('Kéo để sắp xếp. Nút ẩn sẽ nằm trong nút ⋯.')}</DialogDescription>
          </div>
          <DialogClose />
        </DialogHeader>
        <DialogBody className="pb-1">
          <ComposerToolbarEditor layout={layout} tools={tools} onChange={onChange} />
        </DialogBody>
        <DialogFooter className="justify-between">
          <Button variant="ghost" size="sm" onClick={onReset} disabled={!customized}>{tr('Khôi phục mặc định')}</Button>
          <Button size="sm" onClick={onClose} autoFocus>{tr('Xong')}</Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
