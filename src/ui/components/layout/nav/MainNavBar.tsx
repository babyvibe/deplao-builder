import React, { useLayoutEffect, useRef, useState } from 'react';
import { useAppStore } from '@/store/app/appStore';
import { cn } from '@/lib/cn';
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui';
import { BookIcon, ChevronDownIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import NavIcon from './NavIcon';
import { useMainNav, type MainNavEntry } from './useMainNav';
import { ToolsGuideModal } from '../sidebar/Sidebar';

const TAB_CLASS = 'press relative flex shrink-0 items-center gap-2 whitespace-nowrap rounded-t-lg px-3.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring';
const TAB_ACTIVE = 'bg-selected text-primary';
const TAB_IDLE = 'text-muted-foreground hover:bg-muted hover:text-foreground';

function TabFace({ entry, compact, chevron }: { entry: MainNavEntry; compact: boolean; chevron?: boolean }) {
  const dot = !!entry.dot;
  return (
    <>
      <span className="relative inline-flex shrink-0">
        <NavIcon name={entry.icon} size={18} />
        {dot && <span aria-hidden className="absolute -right-1 -top-1 size-2 rounded-full bg-destructive ring-2 ring-card" />}
      </span>
      <span className={compact ? 'sr-only' : undefined}>{entry.label}</span>
      {chevron && <ChevronDownIcon className="size-3.5 opacity-70" />}
    </>
  );
}

const Underline = () => (
  <span aria-hidden className="pointer-events-none absolute inset-x-1.5 bottom-0 h-0.5 rounded-t-full bg-primary" />
);

/** Full view: the main menu as a horizontal tab bar above the page (two levels: "Công cụ" opens a dropdown). */
export default function MainNavBar() {
  const entries = useMainNav();
  const toggleSidebarExpanded = useAppStore(s => s.toggleSidebarExpanded);
  const [showGuide, setShowGuide] = useState(false);
  const [compact, setCompact] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);

  // Icons only when the labelled tabs do not fit: measured with an invisible probe (root font size and language vary).
  useLayoutEffect(() => {
    const container = containerRef.current;
    const probe = probeRef.current;
    if (!container || !probe) return;
    const measure = () => setCompact(probe.offsetWidth > container.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    ro.observe(probe);
    return () => ro.disconnect();
  }, []);

  return (
    <nav aria-label={tr('Menu chính')} className="relative flex h-11 shrink-0 items-stretch border-b border-border bg-card pl-2 pr-3">
      <button
        type="button"
        onClick={toggleSidebarExpanded}
        title={tr('Thoát chế độ xem đầy đủ')}
        aria-label={tr('Thoát chế độ xem đầy đủ')}
        className="press-sm flex size-8 shrink-0 items-center justify-center self-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <svg className="size-[1.125rem]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /><path d="m16 15-3-3 3-3" />
        </svg>
      </button>
      <div className="mx-2 h-5 w-px self-center bg-border" />

      <div ref={containerRef} className="relative flex min-w-0 flex-1 items-stretch gap-0.5 overflow-hidden pt-1.5">
        {entries.map((entry) => {
          const cls = cn(TAB_CLASS, entry.active ? TAB_ACTIVE : TAB_IDLE);
          if (entry.kind === 'item') {
            return (
              <button key={entry.id} type="button" title={compact ? entry.label : undefined} onClick={entry.onSelect}
                aria-current={entry.active ? 'page' : undefined} className={cls}>
                <TabFace entry={entry} compact={compact} />
                {entry.active && <Underline />}
              </button>
            );
          }
          return (
            <DropdownMenu
              key={entry.id}
              align="start"
              triggerClassName="shrink-0"
              className="min-w-[15rem]"
              trigger={
                <button type="button" title={compact ? entry.label : undefined} className={cn(cls, 'h-full')}>
                  <TabFace entry={entry} compact={compact} chevron />
                  {entry.active && <Underline />}
                </button>
              }
            >
              {entry.items.map((item) => (
                <DropdownMenuItem
                  key={item.id}
                  icon={<span className={cn('inline-flex', item.active && 'text-primary')}><NavIcon name={item.icon} size={16} /></span>}
                  onSelect={item.onSelect}
                  aria-current={item.active ? 'page' : undefined}
                  className={item.active ? 'bg-selected text-primary' : undefined}
                  shortcut={item.dot ? <span aria-hidden className="block size-2 rounded-full bg-destructive" /> : undefined}
                >
                  {item.label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem icon={<BookIcon className="size-4" />} onSelect={() => setShowGuide(true)}>
                {tr('Hướng dẫn sử dụng')}
              </DropdownMenuItem>
            </DropdownMenu>
          );
        })}

        <div ref={probeRef} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 flex w-max gap-0.5">
          {entries.map((entry) => (
            <span key={entry.id} className={cn(TAB_CLASS, TAB_IDLE, 'py-2')}>
              <TabFace entry={entry} compact={false} chevron={entry.kind === 'group'} />
            </span>
          ))}
        </div>
      </div>

      {showGuide && <ToolsGuideModal onClose={() => setShowGuide(false)} />}
    </nav>
  );
}
