/**
 * What an account shows while it has no picture (or the picture failed to load). Fills the round avatar box of the caller;
 * `className` sizes it when the caller has no box of its own.
 *
 * - Named after a phone number or id ("+84901234567"): a person silhouette on a neutral background, never "+" or a digit
 *   (lib/accounts/accountFallback).
 * - 'letter': first letter of the name on the primary colour (sidebar rail, full account list, dashboard). The channel is the
 *   badge in the corner, never a channel logo in place of the picture.
 * - 'neutral': first letter on a neutral background (pickers, settings).
 */
import React from 'react';
import { cn } from '@/lib/cn';
import { accountInitial, usesPersonSilhouette } from '@/lib/accounts/accountFallback';
import type { AccountInfo } from '@/store/accounts/accountStore';

export type AccountFallbackVariant = 'letter' | 'neutral';

/** Head and shoulders, cut by the round avatar. Takes the colour of the text around it. */
export function PersonSilhouette({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={cn('size-full', className)}>
      <circle cx="12" cy="9.25" r="4" />
      <path d="M3.5 24C3.5 19 7.5 15.75 12 15.75S20.5 19 20.5 24Z" />
    </svg>
  );
}

export function AccountFallbackAvatar({ account, variant, className }: {
  account: Pick<AccountInfo, 'zalo_id' | 'full_name' | 'channel'>;
  variant: AccountFallbackVariant;
  className?: string;
}) {
  const name = account.full_name || account.zalo_id;
  // h-full w-full (not size-full): a caller that passes its own h-* w-* must win over the default
  const box = 'flex h-full w-full items-center justify-center overflow-hidden';

  if (usesPersonSilhouette(name)) {
    return (
      <span className={cn(box, 'bg-muted-foreground/25 text-muted-foreground', className)} data-fallback="silhouette">
        <PersonSilhouette />
      </span>
    );
  }
  return (
    <span
      className={cn(
        box, 'text-xs',
        variant === 'letter' ? 'bg-primary font-bold text-primary-foreground' : 'bg-muted font-semibold text-foreground',
        className,
      )}
      data-fallback="letter"
    >
      {accountInitial(name)}
    </span>
  );
}
