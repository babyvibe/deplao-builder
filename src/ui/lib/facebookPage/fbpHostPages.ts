/** A Facebook Page is opened with the session of a Messenger account of this Deplao: how to sign in again, what stops when that account leaves. */
import { useAccountStore } from '@/store/accounts/accountStore';
import { useFbpStatusStore } from '@/store/facebookPage/fbpStatusStore';
import { tr } from '../../../shared/i18n';

/**
 * The login window that brings a Page back. A Page has no login of its own: signing in to its Messenger account again is enough;
 * when that account is gone, another one that manages the Page has to be picked.
 */
export function fbpLoginWindow(accountId: string): { channel: 'facebook' | 'facebook_page'; proxyId: number | null } {
  const { reason, hostAccountId } = useFbpStatusStore.getState().status[accountId] || {};
  if (reason === 'no_host') return { channel: 'facebook_page', proxyId: null };
  const host = useAccountStore.getState().accounts.find((a) => a.zalo_id === hostAccountId);
  return { channel: 'facebook', proxyId: host?.proxy_id ?? null };
}

/** Names the Pages an account opens, for the question before it is removed; '' when it opens none. */
export function hostRemovalWarning(accountId: string): string {
  const { status } = useFbpStatusStore.getState();
  const pages = useAccountStore.getState().accounts.filter((a) => status[a.zalo_id]?.hostAccountId === accountId);
  if (!pages.length) return '';
  return tr('Page đang mở bằng tài khoản này sẽ ngừng nhận tin: {{names}}.', { names: pages.map((p) => p.full_name || p.zalo_id).join(', ') });
}
