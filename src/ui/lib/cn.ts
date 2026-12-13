import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';
import { TEXT_SIZE_TOKENS } from './app/uiScale';

// Plain twMerge reads `text-11` as a text colour and drops it next to `text-white`,
// so the small text scale is registered as font sizes here.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: [...TEXT_SIZE_TOKENS],
      // Without this `shadow-card` is read as a shadow colour and survives next to `shadow-sm`.
      shadow: ['card'],
    },
  },
});

/** Join class names and resolve Tailwind conflicts (`cn('px-3', cond && 'px-4')` → `px-4`). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
