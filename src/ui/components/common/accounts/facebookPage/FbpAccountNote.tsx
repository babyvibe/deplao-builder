/**
 * One line under the name of a Facebook Page account: what is wrong and what to do about it, the loading behind the scenes, or the
 * Messenger account that opens the Page. Nothing on an employee machine while all is well (the Boss's accounts are not known there).
 */
import React from 'react';
import { cn } from '@/lib/cn';
import { fbpProgressText, fbpTrouble } from '@/lib/facebookPage/fbpStatus';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useFbpStatusStore } from '@/store/facebookPage/fbpStatusStore';
import { tr } from '../../../../../shared/i18n';

export default function FbpAccountNote({ accountId, className }: { accountId: string; className?: string }) {
  const status = useFbpStatusStore((s) => s.status[accountId]);
  const progress = useFbpStatusStore((s) => s.progress[accountId]);
  const hostName = useAccountStore((s) => s.accounts.find((a) => a.zalo_id === status?.hostAccountId)?.full_name);

  const trouble = fbpTrouble(status);
  if (trouble) return <p className={cn('text-xs text-destructive', className)}>{trouble}</p>;
  const text = (status?.status === 'connected' && fbpProgressText(progress)) || (hostName ? tr('Mở bằng Messenger {{name}}', { name: hostName }) : '');
  return text ? <p className={cn('truncate text-xs text-muted-foreground', className)} title={text}>{text}</p> : null;
}
