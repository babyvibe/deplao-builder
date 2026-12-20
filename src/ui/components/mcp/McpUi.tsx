/**
 * Small building blocks shared by the AI agents (MCP) page and its dialogs: copy button, code block, label + value row
 * with copy, status dot, agent logo and the 1 · 2 · 3 stepper.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { BRAND_LOGOS, type BrandKey } from '@/components/common/brand/brandLogos';
import { CheckIcon, CopyIcon } from '@/components/common/icons';
import { McpIcon } from './McpIcon';
import { cn } from '@/lib/cn';
import { getMcpAgentOrOther } from '../../../shared/mcp/clientCatalog';
import { tr } from '../../../shared/i18n';

// ─── Clipboard ───────────────────────────────────────────────────────────────

/** Copies text. Falls back to a hidden textarea when the async clipboard is not available. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the textarea copy */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/** `copied` is true for 2 seconds after a successful copy. */
export function useCopy(onCopied?: () => void): { copied: boolean; copy: (text: string) => Promise<void> } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const onCopiedRef = useRef(onCopied);
  onCopiedRef.current = onCopied;
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  const copy = useCallback(async (text: string) => {
    if (!(await copyText(text))) return;
    setCopied(true);
    onCopiedRef.current?.();
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 2000);
  }, []);
  return { copied, copy };
}

export function CopyButton({ value, label, className, onCopied, ariaLabel }: {
  value: string;
  /** Button text, default "Sao chép". */
  label?: string;
  className?: string;
  onCopied?: () => void;
  ariaLabel?: string;
}) {
  const { copied, copy } = useCopy(onCopied);
  return (
    <Button
      variant="secondary"
      size="sm"
      className={className}
      aria-label={ariaLabel}
      leftIcon={copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      onClick={() => { void copy(value); }}
    >
      {copied ? tr('Đã sao chép') : (label ?? tr('Sao chép'))}
    </Button>
  );
}

// ─── Code and fields ─────────────────────────────────────────────────────────

/** A command or config to paste, with its own copy button. Long lines scroll sideways instead of wrapping. */
export function CodeBlock({ code, label, onCopied }: { code: string; label?: string; onCopied?: () => void }) {
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span className="text-13 text-muted-foreground">{label ?? ''}</span>
        <CopyButton value={code} onCopied={onCopied} />
      </div>
      <pre
        tabIndex={0}
        className="max-h-60 overflow-auto rounded-lg border border-border/60 bg-muted px-3.5 py-3 font-mono text-xs leading-relaxed text-foreground whitespace-pre"
      >
        {code}
      </pre>
    </div>
  );
}

/** "Label: value [Sao chép]" row for settings the person types into another app one by one. */
export function FieldRow({ label, value, onCopied }: { label: string; value: string; onCopied?: () => void }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border/60 bg-muted px-3.5 py-2.5">
      <span className="w-36 shrink-0 text-13 text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={value}>{value}</code>
      <CopyButton value={value} onCopied={onCopied} />
    </div>
  );
}

// ─── Status, logo, stepper ───────────────────────────────────────────────────

export function StatusDot({ tone }: { tone: 'green' | 'grey' | 'amber' | 'red' }) {
  const color = tone === 'green' ? 'bg-success' : tone === 'amber' ? 'bg-warning' : tone === 'red' ? 'bg-destructive' : 'bg-muted-foreground/50';
  return <span aria-hidden="true" className={cn('inline-block size-2 shrink-0 rounded-full', color)} />;
}

/** Logo of a catalog agent. A logo the app does not have yet shows a plug icon tile (the "Khác" agent) or the first letter. */
export function AgentLogo({ agentId, size = 40, className }: { agentId: string; size?: number; className?: string }) {
  const agent = getMcpAgentOrOther(agentId);
  const known = !!agent.brand && agent.brand in BRAND_LOGOS;
  const letter = (agent.name || '?').trim().charAt(0).toUpperCase();
  return (
    <BrandLogo
      brand={known ? (agent.brand as BrandKey) : undefined}
      size={size}
      className={className}
      fallback={agent.brand === null ? <McpIcon className="size-1/2" /> : <span className="text-sm font-semibold">{letter}</span>}
      fallbackClassName="bg-primary"
    />
  );
}

/** "1 · 2 · 3" progress of the connect dialog: done steps show a tick, the current one has a primary ring. */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex shrink-0 items-center gap-1.5" aria-label={tr('Các bước')}>
      {steps.map((label, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={label} className="flex items-center gap-1.5" aria-current={active ? 'step' : undefined}>
            <span
              title={label}
              className={cn(
                'flex size-7 items-center justify-center rounded-full border text-xs font-semibold',
                done && 'border-primary bg-primary text-primary-foreground',
                active && 'border-primary text-primary ring-2 ring-primary/20',
                !done && !active && 'border-border text-muted-foreground',
              )}
            >
              {done ? <CheckIcon className="size-3.5" /> : index + 1}
            </span>
            {index < steps.length - 1 && <span aria-hidden="true" className={cn('h-px w-4', done ? 'bg-primary' : 'bg-border')} />}
          </li>
        );
      })}
    </ol>
  );
}

// ─── "Đã lưu" mark of a setting that saves at once ───────────────────────────

export type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** `run(save)` shows "Đang lưu…", then "Đã lưu" for 2 seconds, or "Chưa lưu được" with a retry. */
export function useSaveMark(): { state: SaveState; run: (save: () => Promise<boolean>) => Promise<boolean> } {
  const [state, setState] = useState<SaveState>('idle');
  const timer = useRef<number | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);
  const run = useCallback(async (save: () => Promise<boolean>) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    setState('saving');
    let ok = false;
    try {
      ok = await save();
    } catch {
      ok = false;
    }
    if (!alive.current) return ok;
    setState(ok ? 'saved' : 'failed');
    if (ok) timer.current = window.setTimeout(() => { if (alive.current) setState('idle'); }, 2000);
    return ok;
  }, []);
  return { state, run };
}

export function SaveMark({ state, onRetry }: { state: SaveState; onRetry?: () => void }) {
  if (state === 'idle') return null;
  if (state === 'failed') {
    return (
      <span role="alert" className="text-13 text-destructive">
        {tr('Chưa lưu được')}
        {onRetry && (
          <>
            {' · '}
            <button type="button" className="underline underline-offset-2 hover:no-underline" onClick={onRetry}>{tr('Thử lại')}</button>
          </>
        )}
      </span>
    );
  }
  return <span role="status" className="text-13 text-muted-foreground">{state === 'saving' ? tr('Đang lưu…') : tr('Đã lưu')}</span>;
}
