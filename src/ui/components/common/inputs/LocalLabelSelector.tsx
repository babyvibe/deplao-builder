import React, { useRef, useState } from 'react';
import { tr } from '../../../../shared/i18n';
import { cn } from '@/lib/cn';
import { Popover } from '@/components/ui/popover';
import { LIST_CLASS, ROW_CLASS, TRIGGER_BASE, TRIGGER_CHEVRON } from '@/components/ui/select';
import { CheckIcon, ChevronDownIcon } from '@/components/common/icons';

export interface LocalLabelItem {
  id: number;
  name: string;
  color: string;
  text_color?: string;
  emoji?: string;
}

interface LocalLabelSelectorProps {
  labels: LocalLabelItem[];
  selectedIds: number[];
  onChange: (ids: number[]) => void;
  /** Placeholder when nothing selected */
  placeholder?: string;
  /** Disable toggling individual labels (show spinner for this id) */
  togglingId?: number | null;
  /** Show empty-state text */
  emptyText?: string;
}

/**
 * Reusable dropdown multi-select for local labels.
 * The trigger looks like a kit Select and shows the selected labels as coloured badges; the list opens
 * in a kit Popover under it, with a tick box per label. Closing on an outside click is handled by Popover.
 */
export default function LocalLabelSelector({
  labels,
  selectedIds,
  onChange,
  placeholder = tr('Chọn nhãn...'),
  togglingId = null,
  emptyText = tr('Chưa có nhãn nào'),
}: LocalLabelSelectorProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const toggle = (id: number) => {
    onChange(
      selectedIds.includes(id)
        ? selectedIds.filter(x => x !== id)
        : [...selectedIds, id],
    );
  };

  const selected = labels.filter(l => selectedIds.includes(l.id));

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className={cn(TRIGGER_BASE, 'min-h-10 flex-wrap gap-1.5 px-3 py-1.5 cursor-pointer')}
      >
        {selected.length > 0
          ? selected.map(l => (
              <span
                key={l.id}
                className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-11 font-medium leading-none"
                style={{ backgroundColor: l.color || '#3b82f6', color: l.text_color || '#fff' }}
              >
                {l.emoji && <span className="text-9">{l.emoji}</span>}
                <span className="truncate max-w-[3.75rem]">{l.name}</span>
              </span>
            ))
          : <span className="text-xs text-muted-foreground">{placeholder}</span>}
        <ChevronDownIcon className={cn(TRIGGER_CHEVRON, 'ml-auto')} />
      </button>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        matchWidth
        className="flex flex-col"
      >
        <div role="listbox" aria-multiselectable="true" className={LIST_CLASS}>
          {labels.length === 0 && (
            <p className="p-3 text-center text-xs text-muted-foreground">{emptyText}</p>
          )}
          {labels.map(label => {
            const isSelected = selectedIds.includes(label.id);
            const isToggling = togglingId === label.id;
            return (
              <button
                key={label.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => toggle(label.id)}
                disabled={isToggling}
                className={cn(ROW_CLASS, 'w-full text-left hover:bg-muted disabled:cursor-wait', isToggling && 'opacity-50')}
              >
                {/* Tick box */}
                <span
                  className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded border',
                    isSelected ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong',
                  )}
                >
                  {isSelected && <CheckIcon className="size-3" />}
                </span>
                {/* Colour dot */}
                <span
                  className="size-3 shrink-0 rounded-full"
                  style={{ backgroundColor: label.color || '#3b82f6' }}
                />
                {label.emoji && <span className="text-xs">{label.emoji}</span>}
                <span className="truncate">{label.name}</span>
                {isToggling && (
                  <span className="ml-auto text-10 text-muted-foreground animate-pulse">...</span>
                )}
              </button>
            );
          })}
        </div>
      </Popover>
    </>
  );
}
