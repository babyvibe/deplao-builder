/**
 * "Deplao × Ship Nhanh" block under the Ship Nhanh action list of the quick panel: what it is, the carriers, what it does.
 * Flat text and white logo tiles (no brand colours); the ship.nhanh.vn link opens in the OS browser.
 */
import React from 'react';
import { cn } from '@/lib/cn';
import {
  ActivityIcon, AlertIcon, ArrowRightIcon, DollarIcon, EditIcon, ExternalLinkIcon, LinkIcon, SearchIcon, TruckIcon,
} from '@/components/common/icons';
import { openExternalLink } from '@/lib/chat/links/externalLink';
import { NHANH_SHIP_WEB, SHIP_INTRO_CARRIERS } from '../../../../../shared/integrations/nhanhship/constants';
import { tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { CARRIER_LOGO_URLS } from './CarrierLogo';


const FEATURES: ReadonlyArray<{ Icon: typeof SearchIcon; text: string }> = [
  { Icon: SearchIcon, text: tr('So sánh cước nhiều hãng cùng lúc') },
  { Icon: EditIcon, text: tr('Tạo vận đơn ngay trong hội thoại') },
  { Icon: ActivityIcon, text: tr('Theo dõi hành trình, báo khi đổi trạng thái') },
  { Icon: AlertIcon, text: tr('Khiếu nại hàng hỏng, thất lạc: Ship Nhanh làm việc với hãng') },
  { Icon: DollarIcon, text: tr('Thu hộ COD, đối soát tự động trên ship.nhanh.vn') },
];

/** Four-step flow shown under the feature list. */
const FLOW: ReadonlyArray<{ Icon: typeof SearchIcon; title: string; note: string }> = [
  { Icon: LinkIcon, title: tr('Kết nối Nhanh'), note: tr('Một lần') },
  { Icon: EditIcon, title: tr('Tạo vận đơn'), note: tr('So cước, chọn hãng') },
  { Icon: TruckIcon, title: tr('Hãng lấy hàng'), note: tr('Giao tới khách') },
  { Icon: ActivityIcon, title: tr('Theo dõi đơn'), note: tr('Tự cập nhật') },
];

function CarrierGroup({ label, carriers }: { label: string; carriers: readonly { key: string; name: string }[] }) {
  return (
    <div>
      <p className="mb-1 text-[0.6875rem] text-muted-foreground">{label}</p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2">
        {carriers.map(({ key, name }) => {
          // Every carrier in SHIP_INTRO_CARRIERS has its PNG.
          const url = CARRIER_LOGO_URLS[key];
          return (
            <div
              key={key}
              className="flex h-11 items-center justify-center rounded-lg border border-border p-1.5"
              style={{ backgroundColor: '#fff' }}
              title={name}
            >
              <img src={url} alt={name} title={name} className="max-h-7 max-w-[85%] object-contain" />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface ShipNhanhIntroProps {
  className?: string;
  /** Not connected: shows the primary "Kết nối Ship Nhanh" button that opens the compact ConnectPanel. */
  onConnect?: () => void;
}

export default function ShipNhanhIntro({ className, onConnect }: ShipNhanhIntroProps) {
  return (
    <section className={cn('rounded-xl border border-border bg-card/40 px-3 py-3', className)}>
      <h4 className="text-sm font-semibold text-foreground">{tr('Deplao × Ship Nhanh')}</h4>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        {trx('Phần mềm giao hàng của Nhanh.vn, <0>miễn phí sử dụng</0>: một tài khoản, gửi qua nhiều hãng.', { 0: <span className="font-medium text-foreground" /> })}
      </p>
      {onConnect ? (
        <button
          type="button"
          onClick={onConnect}
          className="mt-2.5 inline-flex items-center justify-center rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-500 press"
        >
          {tr('Kết nối Ship Nhanh')}
        </button>
      ) : null}

      <h5 className="mt-3 text-[0.6875rem] font-semibold text-foreground">{tr('Hãng vận chuyển')}</h5>
      <div className="mt-1.5 space-y-2">
        <CarrierGroup label={tr('Giao thường')} carriers={SHIP_INTRO_CARRIERS.standard} />
        <CarrierGroup label={tr('Hoả tốc trong ngày')} carriers={SHIP_INTRO_CARRIERS.instant} />
      </div>

      <h5 className="mt-3 text-[0.6875rem] font-semibold text-foreground">{tr('Tính năng')}</h5>
      <ul className="mt-1.5 space-y-1.5">
        {FEATURES.map(({ Icon, text }) => (
          <li key={text} className="flex items-start gap-1.5 text-[0.6875rem] leading-snug text-foreground">
            <Icon className="mt-0.5 h-4 w-4 flex-shrink-0 text-muted-foreground" />
            <span>{text}</span>
          </li>
        ))}
      </ul>

      <h5 className="mt-3 text-[0.6875rem] font-semibold text-foreground">{tr('Cách hoạt động')}</h5>
      <ol className="mt-1.5 grid grid-cols-4 gap-1">
        {FLOW.map(({ Icon, title, note }, i) => (
          <li key={title} className="relative flex min-w-0 flex-col items-center text-center">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Icon className="h-4 w-4" />
            </span>
            <span className="mt-1 text-[0.6875rem] font-medium leading-tight text-foreground">{title}</span>
            <span className="text-[0.6875rem] leading-tight text-muted-foreground">{note}</span>
            {i < FLOW.length - 1 ? (
              <ArrowRightIcon aria-hidden className="absolute -right-2.5 top-2 h-4 w-4 text-muted-foreground" />
            ) : null}
          </li>
        ))}
      </ol>

      <button
        type="button"
        onClick={() => openExternalLink(NHANH_SHIP_WEB)}
        className="mt-3 inline-flex items-center gap-1 text-[0.6875rem] font-medium text-blue-400 hover:underline"
      >
        {tr('Xem thêm tại ship.nhanh.vn')}
        <ExternalLinkIcon className="h-3.5 w-3.5" />
      </button>
    </section>
  );
}
