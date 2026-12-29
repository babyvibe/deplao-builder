/**
 * Line on top of the search results while the merged inbox is narrowed to one account on the left: says whose conversations
 * are searched, and removes that filter so the same text is searched in every merged account.
 */
import React from 'react';
import { Button } from '@/components/ui';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { tr } from '../../../../shared/i18n';

export function SearchAccountScope({ account, onSearchAll }: {
  account: Pick<AccountInfo, 'zalo_id' | 'full_name' | 'avatar_url' | 'channel'>;
  onSearchAll: () => void;
}) {
  return (
    <div data-search-scope className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-primary/10 px-3 py-2">
      <AccountAvatar account={account} size={32} />
      {/* The name keeps its room: in a narrow column the button goes to the next line instead of squeezing it */}
      <div className="min-w-0 flex-1 basis-32 text-13 leading-snug">
        <p className="truncate text-muted-foreground">{tr('Đang lọc theo tài khoản')}</p>
        <p className="truncate font-medium text-foreground" title={account.full_name || account.zalo_id}>{account.full_name || account.zalo_id}</p>
      </div>
      {/* Same blue as "Đóng" right above: the kit's link blue is hard to read on the tint in the dark theme */}
      <Button variant="link" size="sm" className="text-blue-400" title={tr('Bỏ lọc ở danh sách bên trái, tìm trong mọi tài khoản đang gộp')} onClick={onSearchAll}>
        {tr('Tìm tất cả')}
      </Button>
    </div>
  );
}
