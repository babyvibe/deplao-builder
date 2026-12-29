/** Inline keyboard under a Telegram bot message, comment or channel post. */
import React from 'react';
import { cn } from '@/lib/cn';
import { MessageButton, type MessageButtonTone } from '../../messages/MessageButtons';
import type { TelegramInlineButton } from '../../../../../shared/telegram/inlineButtons';

/** Rows this long (calendar, keypad) get tighter gaps so they still fit a narrow window. */
const DENSE_ROW = 4;

const icon = (children: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="size-3.5">
    {children}
  </svg>
);
const LINK_ICON = icon(<path d="M7 17 17 7M9 7h8v8" />);
const APP_ICON = icon(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" /></>);
const ICONS: Partial<Record<TelegramInlineButton['type'], React.ReactNode>> = { url: LINK_ICON, url_auth: LINK_ICON, webview: APP_ICON };

export function TelegramInlineButtons({ rows, tone, onPress, locked, fitContent, className }: {
  /** Button rows as parsed: positions are what a callback button is pressed by. */
  rows: TelegramInlineButton[][];
  tone: MessageButtonTone;
  /** Returns a Promise when waiting for the bot. */
  onPress: (button: TelegramInlineButton, row: number, col: number) => void | Promise<unknown>;
  /** 'all': nothing can be pressed; 'callback': links still open. */
  locked?: 'all' | 'callback';
  /** Take the width of the content above and never widen it (photo, file, video frames). */
  fitContent?: boolean;
  className?: string;
}) {
  // The ref stops a second press before the next render; the state draws the spinner.
  const pending = React.useRef(new Set<string>());
  const [, redraw] = React.useReducer((n: number) => n + 1, 0);

  const press = (id: string, button: TelegramInlineButton, row: number, col: number) => {
    if (pending.current.has(id)) return;
    const result = onPress(button, row, col);
    if (!result || typeof result.then !== 'function') return;
    pending.current.add(id);
    redraw();
    const done = () => {
      pending.current.delete(id);
      redraw();
    };
    void result.then(done, done);
  };

  return (
    // Natural width up to 26rem, stretched when the message is wider
    <div className={cn('flex flex-col gap-1.5', fitContent ? 'w-0 min-w-full' : 'w-fit min-w-full max-w-[26rem]', className)}>
      {rows.map((row, rowIndex) => {
        if (!row.length) return null;
        const dense = row.length >= DENSE_ROW;
        return (
          <div key={rowIndex} className={cn('grid', dense ? 'gap-1' : 'gap-1.5')}
            style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}>
            {row.map((button, col) => {
              // Text and key are part of the id: a button the bot put in this place is not the one being waited for
              const id = JSON.stringify([rowIndex, col, button.text, button.key]);
              return (
                <MessageButton
                  key={col}
                  tone={tone}
                  label={button.text}
                  icon={ICONS[button.type]}
                  title={button.type === 'url' || button.type === 'url_auth' ? button.url : undefined}
                  pressable={!(locked === 'all' || (locked === 'callback' && button.type === 'callback'))}
                  busy={pending.current.has(id)}
                  className={dense ? 'px-1' : undefined}
                  onPress={() => press(id, button, rowIndex, col)}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
