/**
 * WaLoginAdvanced: collapsed "Nâng cao" block of the WhatsApp login (how much history the phone sends on pairing).
 */
import { useState } from 'react';
import { SegmentedControl } from '@/components/ui';
import { tr } from '../../../../../shared/i18n';
import type { WaHistoryDepth } from './useWaLogin';

export default function WaLoginAdvanced({ value, onChange }: { value: WaHistoryDepth; onChange: (v: WaHistoryDepth) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="self-start text-sm text-muted-foreground hover:text-foreground flex items-center gap-1.5"
      >
        <svg className={`size-3.5 ${open ? 'rotate-90' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <polyline points="9 18 15 12 9 6" />
        </svg>
        {tr('Nâng cao')}
      </button>
      {open && (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">{tr('Lịch sử tin nhắn lấy về')}</span>
          <SegmentedControl<WaHistoryDepth>
            aria-label={tr('Lịch sử tin nhắn lấy về')}
            value={value}
            onValueChange={onChange}
            items={[{ value: 'recent', label: tr('Gần đây') }, { value: 'full', label: tr('Toàn bộ') }]}
          />
          <p className="text-13 text-muted-foreground">
            {value === 'full' ? tr('Lấy toàn bộ lịch sử điện thoại cho phép. Có thể mất vài phút.') : tr('Chỉ lấy các cuộc trò chuyện gần đây.')}
          </p>
        </div>
      )}
    </div>
  );
}
