/**
 * Buttons a message brings along: under a card of a Facebook Page, a Zalo OA, a Telegram bot, an Instagram share or a WhatsApp business.
 * Each one is a block of its own that stands out from its bubble in both themes (`.msg-button`, index.css).
 *  - `tone`: what the button lies on: a received bubble, a bubble of our own, or the chat itself (Telegram, WhatsApp under a photo).
 *  - `pressable={false}`: only the person who got the message can press it. It keeps its shape and its words stay readable. Never `disabled`:
 *    a disabled button swallows the right click that opens the menu of the message.
 */
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type MessageButtonTone = 'in' | 'out' | 'page';

export function MessageButton({ tone, label, icon, title, pressable = true, busy = false, onPress, className }: {
  tone: MessageButtonTone;
  label: ReactNode;
  icon?: ReactNode;
  title?: string;
  pressable?: boolean;
  busy?: boolean;
  onPress?: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      data-tone={tone}
      tabIndex={pressable ? undefined : -1}
      aria-disabled={!pressable || busy || undefined}
      aria-busy={busy || undefined}
      onClick={(e) => {
        if (!pressable) return;
        e.stopPropagation();
        if (!busy) onPress?.();
      }}
      className={cn(
        'msg-button flex min-h-9 min-w-0 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-center text-13 font-semibold leading-snug',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', pressable && 'msg-button-on press', className,
      )}
    >
      {busy ? <Spinner /> : icon ? <span className="flex-shrink-0" aria-hidden="true">{icon}</span> : null}
      <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">{label}</span>
    </button>
  );
}

const Spinner = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className="size-3.5 flex-shrink-0 animate-spin" aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-6.2-8.6" />
  </svg>
);

/** The buttons at the foot of a card, one under the other. */
export const MessageButtonList = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn('flex flex-col gap-1.5 px-2 pb-2', className)}>{children}</div>
);
