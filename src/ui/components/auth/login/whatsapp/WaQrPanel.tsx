/**
 * WaQrPanel: QR step. Shows the QR (renewed on every qr event), the countdown and "Làm mới" once it expires.
 */
import { Button } from '@/components/ui';
import { Spinner } from '@/components/common/PageLoading';
import { tr } from '../../../../../shared/i18n';
import WaQrImage from './WaQrImage';
import WaSteps from './WaSteps';
import type { WaLoginState } from './useWaLogin';

function mmss(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

export default function WaQrPanel({ state, onRefresh }: { state: WaLoginState; onRefresh: () => void }) {
  const expired = state.phase === 'qr' && state.secondsLeft <= 0;
  return (
    <div className="flex flex-col items-center gap-5">
      <div className="relative size-64">
        {state.phase === 'qr' && state.qr ? (
          <>
            <WaQrImage code={state.qr} className={expired ? 'opacity-20' : ''} />
            {expired && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
                <p className="text-sm text-foreground">{tr('Mã QR đã hết hạn')}</p>
                <Button size="sm" onClick={onRefresh}>{tr('Làm mới')}</Button>
              </div>
            )}
          </>
        ) : (
          <div className="size-64 rounded-xl bg-muted flex items-center justify-center" role="status" aria-label={tr('Đang tạo mã QR...')}>
            <Spinner size={8} />
          </div>
        )}
      </div>
      {state.phase === 'qr' && !expired && (
        <p className="text-sm font-mono tabular-nums text-muted-foreground" aria-live="off">{mmss(state.secondsLeft)}</p>
      )}
      <WaSteps steps={[
        tr('Mở WhatsApp trên điện thoại'),
        tr('Vào Cài đặt → Thiết bị liên kết'),
        tr('Chọn Liên kết thiết bị rồi quét mã này'),
      ]} />
    </div>
  );
}
