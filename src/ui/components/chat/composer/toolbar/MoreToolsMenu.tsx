/**
 * The ⋯ menu of the composer toolbar: every tool the user moved off the row (by default poll, reminder and integrations),
 * in their order, and the gear that opens the toolbar settings.
 */
import React from 'react';
import { SettingsIcon } from '@/components/common/icons';
import { tr } from '../../../../../shared/i18n';

export interface MoreMenuTool {
  id: string;
  label: string;
  sublabel?: string;
  icon: React.ReactNode;
  color?: string;
  /** Turned on (formatting bar, AI suggestions…): a dot at the end of the row. */
  active?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export default function MoreToolsMenu({ title, tools, align = 'right', anchorRef, onCustomize, onClose }: {
  title: string;
  tools: MoreMenuTool[];
  /** Side of the ⋯ button the menu lines up with (it opens toward the wider side of the toolbar). */
  align?: 'left' | 'right';
  /** The ⋯ button: pressing it again toggles the menu instead of closing and reopening it. */
  anchorRef?: React.RefObject<HTMLElement | null>;
  onCustomize: () => void;
  onClose: () => void;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchorRef?.current?.contains(target)) return;
      onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current(); };
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', onDown);
      document.addEventListener('keydown', onKey);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchorRef]);

  return (
    <div
      ref={ref}
      role="menu"
      className={`absolute bottom-full ${align === 'left' ? 'left-0' : 'right-0'} mb-2 bg-card border border-border rounded-2xl shadow-2xl z-50 w-60 py-1.5 overflow-hidden`}
    >
      <div className="flex items-center justify-between gap-2 pl-4 pr-1.5 pb-1">
        <p className="text-11 text-muted-foreground font-medium uppercase tracking-wide">{title}</p>
        <button
          type="button"
          onClick={onCustomize}
          title={tr('Tuỳ chỉnh thanh công cụ')}
          aria-label={tr('Tuỳ chỉnh thanh công cụ')}
          className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors press-sm"
        >
          <SettingsIcon className="w-4 h-4" />
        </button>
      </div>
      <div className="max-h-[min(60vh,28rem)] overflow-y-auto">
        {tools.length === 0 ? (
          <p className="px-4 pb-2 pt-1 text-xs text-muted-foreground leading-relaxed">{tr('Nút bạn ẩn khỏi thanh công cụ sẽ nằm ở đây.')}</p>
        ) : tools.map(tool => (
          <button
            key={tool.id}
            type="button"
            role="menuitem"
            disabled={tool.disabled}
            onClick={tool.onSelect}
            title={tool.sublabel || undefined}
            className="w-full flex items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-muted/70 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <span className={`flex-shrink-0 w-[1.125rem] flex items-center justify-center ${tool.color || 'text-muted-foreground'}`}>{tool.icon}</span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{tool.label}</span>
            {tool.active && <span className="w-1.5 h-1.5 flex-shrink-0 rounded-full bg-primary" aria-hidden="true" />}
          </button>
        ))}
      </div>
    </div>
  );
}
