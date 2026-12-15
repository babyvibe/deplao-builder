/**
 * Merged inbox: the bar under the composer naming the account the reply goes out from. Accounts with the same name are
 * told apart by the channel badge on the picture and the phone (else @username, else UID) after the name.
 */
import React from 'react';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import { accountSecondaryLine, type SelectableAccount } from '@/components/common/accounts/AccountSelect';
import { UserIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';

/** Shown after the name: phone, else @username, else the UID; empty when the name already is that value. */
export function replyingFromDetail(account: SelectableAccount): string {
  const detail = accountSecondaryLine(account);
  return detail === (account.full_name || account.zalo_id) ? '' : detail;
}

export default function ReplyingFromBar({ account }: { account: SelectableAccount }) {
  const name = account.full_name || account.zalo_id;
  const detail = replyingFromDetail(account);
  return (
    <div className="flex min-w-0 items-center gap-2 border-t border-blue-900/40 bg-blue-950/50 px-3 py-1">
      <UserIcon className="size-3 shrink-0 text-blue-400" />
      <span className="shrink-0 text-11 text-muted-foreground">{tr('Đang trả lời từ:')}</span>
      <AccountAvatar account={account} size={24} />
      <span className="flex min-w-0 items-baseline gap-1.5 text-11" title={detail ? `${name} · ${detail}` : name}>
        <span className="min-w-0 truncate font-medium text-blue-300">{name}</span>
        {detail && (
          <span className="shrink-0 tabular-nums text-muted-foreground">
            <span aria-hidden="true">· </span>{detail}
          </span>
        )}
      </span>
    </div>
  );
}
