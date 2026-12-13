/**
 * ConfirmDialog - Confirm dialog, replacement for window.confirm().
 * A thin wrapper over the kit Dialog (size sm): the title with its icon, the message, an optional tick box,
 * then Huỷ (left, grey) and the confirm button (destructive for `danger`).
 *
 * Usage (imperative, anywhere):
 *   import { showConfirm } from '../common/ConfirmDialog';
 *   const ok = await showConfirm({ title: 'Xóa?', message: 'Không thể hoàn tác.' });
 *
 * Usage (as component):
 *   <ConfirmDialog open={open} title="..." message="..." onConfirm={...} onCancel={...} />
 */
import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { tr } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { cn } from '@/lib/cn';

export type ConfirmVariant = 'danger' | 'warning' | 'info';

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  variant?: ConfirmVariant;
  /** Tick box under the message (showConfirmChoice returns its state); unticked unless defaultChecked. */
  option?: { label: string; hint?: string; defaultChecked?: boolean };
}

const ICON_CLASS: Record<ConfirmVariant, string> = {
  danger: 'bg-destructive/10 text-destructive',
  warning: 'bg-warning/15 text-warning',
  info: 'bg-info/10 text-info',
};

const ICON_PATH: Record<ConfirmVariant, React.ReactNode> = {
  danger: (
    <>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2" />
    </>
  ),
  warning: (
    <>
      <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="8" x2="12" y2="12" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </>
  ),
};

// ─── Component ────────────────────────────────────────────────────────────────
export function ConfirmDialog({
  open,
  title,
  message,
  confirmText = tr('Xác nhận'),
  cancelText = tr('Huỷ'),
  variant = 'danger',
  option,
  onConfirm,
  onCancel,
}: ConfirmOptions & {
  open: boolean;
  /** `checked`: state of the tick box (false without one). */
  onConfirm: (checked: boolean) => void;
  onCancel: () => void;
}) {
  const [checked, setChecked] = useState(!!option?.defaultChecked);

  // Enter confirms (Escape and the overlay go through Dialog's onOpenChange).
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing) return;
      // A focused control acts on Enter itself (Huỷ, the confirm button, a field); only the panel confirms.
      const target = e.target as Element | null;
      if (target?.closest?.('button, a, textarea, input, [role="button"], [role="checkbox"], [role="switch"]')) return;
      onConfirm(checked);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onConfirm, checked]);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel(); }} size="sm">
      <DialogHeader>
        <div className="flex min-w-0 items-start gap-3">
          <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-full', ICON_CLASS[variant])}>
            <svg width="1.25rem" height="1.25rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              {ICON_PATH[variant]}
            </svg>
          </span>
          <DialogTitle className="min-w-0 pt-1.5">{title}</DialogTitle>
        </div>
      </DialogHeader>
      {message || option ? (
        <DialogBody>
          {message ? <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">{message}</p> : null}
          {option ? (
            <Checkbox
              checked={checked}
              onCheckedChange={setChecked}
              label={option.label}
              description={option.hint}
            />
          ) : null}
        </DialogBody>
      ) : null}
      <DialogFooter>
        <Button variant="secondary" onClick={onCancel}>
          {cancelText}
        </Button>
        <Button
          variant={variant === 'danger' ? 'destructive' : 'primary'}
          autoFocus
          onClick={() => onConfirm(checked)}
        >
          {confirmText}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

// ─── Imperative API ───────────────────────────────────────────────────────────

/**
 * showConfirm - Imperative confirm dialog (returns Promise<boolean>)
 * Replaces window.confirm() globally.
 *
 * @example
 * const ok = await showConfirm({ title: 'Xóa tài khoản?', message: 'Không thể hoàn tác.', variant: 'danger' });
 * if (!ok) return;
 */
export function showConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const cleanup = (result: boolean) => {
      root.unmount();
      container.remove();
      resolve(result);
    };

    root.render(
      <ConfirmDialog
        {...options}
        open
        onConfirm={() => cleanup(true)}
        onCancel={() => cleanup(false)}
      />
    );
  });
}

/** showConfirmChoice - confirm dialog with a tick box (`option`): whether it was confirmed and the box ticked. */
export function showConfirmChoice(options: ConfirmOptions & { option: NonNullable<ConfirmOptions['option']> }): Promise<{ ok: boolean; checked: boolean }> {
  return new Promise(resolve => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const cleanup = (result: { ok: boolean; checked: boolean }) => {
      root.unmount();
      container.remove();
      resolve(result);
    };

    root.render(
      <ConfirmDialog
        {...options}
        open
        onConfirm={(checked) => cleanup({ ok: true, checked })}
        onCancel={() => cleanup({ ok: false, checked: false })}
      />
    );
  });
}

// ─── useConfirm hook ──────────────────────────────────────────────────────────

/**
 * useConfirm - React hook for inline confirm dialog (renders in component tree)
 *
 * @example
 * const { confirm, ConfirmModal } = useConfirm();
 * const ok = await confirm({ title: 'Rời nhóm?', variant: 'warning' });
 * return <div>...{ConfirmModal}</div>;
 */
export function useConfirm() {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);

  const confirm = useCallback((options: ConfirmOptions): Promise<boolean> => {
    return new Promise(resolve => {
      setState({ ...options, resolve });
    });
  }, []);

  const handleConfirm = useCallback(() => {
    state?.resolve(true);
    setState(null);
  }, [state]);

  const handleCancel = useCallback(() => {
    state?.resolve(false);
    setState(null);
  }, [state]);

  const ConfirmModal = state ? (
    <ConfirmDialog
      {...state}
      open
      onConfirm={handleConfirm}
      onCancel={handleCancel}
    />
  ) : null;

  return { confirm, ConfirmModal };
}
