/**
 * Bar under the tabs of the conversation list while filters of the ⋮ menu are on: one chip per filter (✕ removes it), how
 * many conversations are left, and, from two filters on, a button that removes them all. The chips stay on one line however
 * many there are; the mouse wheel over the bar slides them sideways.
 */
import React, { useEffect, useRef } from 'react';
import { ActiveFilterChip, Button, type ActiveFilterChipProps } from '@/components/ui';
import { useSideScroll } from '@/hooks/layout/useSideScroll';
import { appLocale, tr } from '../../../../shared/i18n';

export interface ActiveFilter extends Pick<ActiveFilterChipProps, 'icon' | 'title' | 'tone' | 'removeLabel' | 'onRemove'> {
  id: string;
  label: React.ReactNode;
}

export function ActiveFiltersBar({ filters, count, onClearAll }: {
  filters: ActiveFilter[];
  /** Conversations left in the list, undefined while they are still being read. */
  count?: number;
  /** Given while several filters are on (a lit tab counts as one). A single filter is removed with its own ✕. */
  onClearAll?: () => void;
}) {
  const { lineRef, fade, slide, reveal } = useSideScroll();
  const chipsRef = useRef<HTMLDivElement>(null);
  const ids = filters.map((filter) => filter.id).join('|');
  const shownRef = useRef(ids);
  // The filter that was just chosen can land outside the line: slide to its chip
  useEffect(() => {
    const before = shownRef.current.split('|');
    shownRef.current = ids;
    const added = ids.split('|').findIndex((id) => !before.includes(id));
    if (added >= 0) reveal(chipsRef.current?.children[added]);
  }, [ids, reveal]);

  const left = count !== undefined && (
    <span className="whitespace-nowrap text-13 tabular-nums text-muted-foreground">
      {tr('{{v1}} hội thoại', { v1: count.toLocaleString(appLocale()) })}
    </span>
  );
  return (
    <div className="border-b border-border py-2" onWheel={slide}>
      <div className="flex items-center">
        <div ref={lineRef} data-fade={fade} className="scroll-x-hidden min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
          <div ref={chipsRef} className="flex w-max items-center gap-1.5 px-2">
            {filters.map(({ id, label, ...chip }) => <ActiveFilterChip key={id} {...chip}>{label}</ActiveFilterChip>)}
          </div>
        </div>
        {!onClearAll && <span className="shrink-0 pr-3">{left}</span>}
      </div>
      {onClearAll && (
        // A line of its own: the button stays in the same place however many chips there are
        <div className="mt-1.5 flex items-center gap-3 px-3">
          {left}
          {/* text-blue-400: same blue as the lit tab, easier to read than the kit's link blue in the dark theme */}
          <Button variant="link" size="sm" className="ml-auto text-blue-400" onClick={onClearAll}>{tr('Bỏ lọc tất cả')}</Button>
        </div>
      )}
    </div>
  );
}
