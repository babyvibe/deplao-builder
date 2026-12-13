import React from 'react';
import { cn } from '@/lib/cn';
import { openExternalLink } from '@/lib/chat/links/externalLink';
import { NHANH_SHIP_WEB } from '../../../../../shared/integrations/nhanhship/constants';
import { tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

/**
 * Money belongs to Nhanh Ship: Deplao never holds COD, fees or payouts.
 * One line with the support link, shown on every connection screen.
 */
export default function MoneyNote({ className }: { className?: string }) {
  return (
    <p className={cn('text-11 leading-relaxed text-muted-foreground', className)}>
      {trx('Tiền COD, cước, đối soát và khiếu nại về tiền làm trực tiếp với Ship Nhanh tại <0>ship.nhanh.vn</0>.', {
        0: (
          <button
            type="button"
            onClick={() => openExternalLink(NHANH_SHIP_WEB)}
            className="text-blue-400 hover:underline"
            title={tr('Mở ship.nhanh.vn bằng trình duyệt')}
          />
        ),
      })}
    </p>
  );
}
