/**
 * WhatsAppLoginTab: WhatsApp login step of AddAccountModal (after the proxy step). Two ways to link the phone:
 * QR code (default) or pairing code from a phone number; passkey prompt, clear errors, history depth under "Nâng cao".
 * State lives in whatsapp/useWaLogin; the proxy chosen in the modal is passed in as proxyId.
 */
import { useEffect, useState } from 'react';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { Spinner } from '@/components/common/PageLoading';
import { tr } from '../../../../shared/i18n';
import WaLoginAdvanced from './whatsapp/WaLoginAdvanced';
import WaPairPanel from './whatsapp/WaPairPanel';
import WaQrPanel from './whatsapp/WaQrPanel';
import { useWaLogin, type WaHistoryDepth } from './whatsapp/useWaLogin';

export interface WhatsAppLoginTabProps {
  onSuccess: () => void;
  proxyId?: number | null;
}

type Mode = 'qr' | 'code';

export default function WhatsAppLoginTab({ onSuccess, proxyId }: WhatsAppLoginTabProps) {
  const [mode, setMode] = useState<Mode>('qr');
  const [historyDepth, setHistoryDepth] = useState<WaHistoryDepth>('recent');
  const { state, startQr, startPhone, confirmPasskey, cancel } = useWaLogin(onSuccess);

  // The QR tab starts its login on open (and again when the history depth changes)
  useEffect(() => {
    if (mode === 'qr') void startQr({ proxyId, historyDepth });
  }, [mode, historyDepth, proxyId, startQr]);

  const switchMode = (next: string) => {
    if (next === mode) return;
    void cancel();
    setMode(next as Mode);
  };

  const { phase } = state;

  if (phase === 'success') {
    return (
      <div className="py-8 flex flex-col items-center gap-3 text-center" role="status">
        <p className="text-green-400 font-semibold text-lg">{tr('Đăng nhập thành công!')}</p>
        {state.phone && <p className="text-sm text-muted-foreground">{state.phone}</p>}
      </div>
    );
  }

  if (phase === 'paired') {
    return (
      <div className="py-8 flex flex-col items-center gap-3 text-center" role="status">
        <Spinner size={8} />
        <p className="text-sm text-foreground">{tr('Đã ghép nối. Đang hoàn tất thiết lập tài khoản...')}</p>
        {state.phone && <p className="text-13 text-muted-foreground">{state.phone}</p>}
      </div>
    );
  }

  if (phase === 'passkey') {
    return (
      <div className="py-6 flex flex-col items-center gap-4 text-center" role="status">
        <p className="text-foreground font-medium">{tr('WhatsApp yêu cầu xác minh bằng passkey')}</p>
        <p className="text-sm text-muted-foreground">{tr('Hoàn tất xác minh passkey trên điện thoại của bạn.')}</p>
        {state.passkey?.needsConfirm ? (
          <>
            {state.passkey.code && <p className="text-2xl font-mono font-semibold tracking-widest tabular-nums">{state.passkey.code}</p>}
            <p className="text-13 text-muted-foreground">{tr('Mã trên điện thoại trùng với mã này thì bấm Xác nhận.')}</p>
            <Button onClick={() => void confirmPasskey()}>{tr('Xác nhận')}</Button>
          </>
        ) : (
          <Spinner size={6} />
        )}
        <Button variant="secondary" onClick={() => void cancel()}>{tr('Huỷ')}</Button>
      </div>
    );
  }

  if (phase === 'error' && state.error) {
    const { kind, message } = state.error;
    return (
      <div className="py-6 flex flex-col items-center gap-4 text-center">
        <p className="text-foreground font-medium" role="alert">{message}</p>
        {kind !== 'clientOutdated' && (
          <Button onClick={() => (mode === 'qr' ? void startQr({ proxyId, historyDepth }) : void cancel())}>
            {mode === 'qr' ? tr('Làm mới') : tr('Thử lại')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Tabs value={mode} onValueChange={switchMode} variant="pills">
        <TabsList>
          <TabsTrigger value="qr">{tr('Quét mã QR')}</TabsTrigger>
          <TabsTrigger value="code">{tr('Mã ghép nối')}</TabsTrigger>
        </TabsList>
        <TabsContent value="qr" className="pt-5">
          <WaQrPanel state={state} onRefresh={() => void startQr({ proxyId, historyDepth })} />
        </TabsContent>
        <TabsContent value="code" className="pt-5">
          <WaPairPanel state={state} onSubmit={(phone) => void startPhone(phone, { proxyId, historyDepth })} />
        </TabsContent>
      </Tabs>
      <WaLoginAdvanced value={historyDepth} onChange={setHistoryDepth} />
      {mode === 'code' && phase === 'code' && (
        <Button variant="secondary" onClick={() => void cancel()}>{tr('Huỷ')}</Button>
      )}
    </div>
  );
}
