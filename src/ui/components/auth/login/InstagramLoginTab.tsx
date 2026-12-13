/**
 * InstagramLoginTab: Instagram login step of AddAccountModal (opened after the proxy step). Username + password, then whatever
 * Instagram asks (code, approval on another device, profile choice, verification window): the Messenger wizard machinery
 * (NativeLoginWizard) with the Instagram adapter.
 */
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import ipc from '@/lib/ipc';
import { tr } from '../../../../shared/i18n';
import NativeLoginWizard from './NativeLoginWizard';
import { INSTAGRAM_LOGIN_ADAPTER } from './instagram/igLoginAdapter';

export interface InstagramLoginTabProps {
  onSuccess: () => void;
  proxyId?: number | null;
}

export default function InstagramLoginTab({ onSuccess, proxyId }: InstagramLoginTabProps) {
  const { showNotification } = useAppStore();
  const { setAccounts } = useAccountStore();
  return (
    <NativeLoginWizard
      adapter={INSTAGRAM_LOGIN_ADAPTER}
      proxyId={proxyId}
      onSuccess={onSuccess}
      footer={<p className="text-muted-foreground text-11 text-center pt-1 leading-relaxed">{tr('Mở app Instagram để xác minh nếu Instagram yêu cầu.')}</p>}
      onDone={async () => {
        showNotification(INSTAGRAM_LOGIN_ADAPTER.doneNotices.progress, 'success');
        const accounts = await ipc.login?.getAccounts();
        if (accounts?.accounts) setAccounts(accounts.accounts);
        showNotification(INSTAGRAM_LOGIN_ADAPTER.doneNotices.added, 'success');
      }}
    />
  );
}
