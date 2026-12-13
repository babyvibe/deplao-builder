/**
 * The account's own picture as an <img>. When it does not load (expired Facebook link, missing file) it shows `fallback`
 * and asks for a fresh picture once per link (retryAccountAvatar). The picture comes back by itself when the store gets a
 * new link: from that request, from event:accountProfile (renewed when the account connects) or "Cập nhật thông tin".
 */
import React from 'react';
import { retryAccountAvatar } from '@/lib/accounts/accountAvatarRetry';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import type { AccountInfo } from '@/store/accounts/accountStore';

export function AccountAvatarImage({ account, className, alt = '', fallback = null }: {
  account: Pick<AccountInfo, 'zalo_id' | 'avatar_url' | 'channel'>;
  className?: string;
  alt?: string;
  /** Shown while there is no picture or the current link failed */
  fallback?: React.ReactNode;
}) {
  const url = account.avatar_url || '';
  const [failedUrl, setFailedUrl] = React.useState('');
  if (!url || failedUrl === url) return <>{fallback}</>;
  return (
    <img
      src={toLocalMediaUrl(url)}
      alt={alt}
      className={className}
      onError={() => {
        setFailedUrl(url);
        retryAccountAvatar(account);
      }}
    />
  );
}
