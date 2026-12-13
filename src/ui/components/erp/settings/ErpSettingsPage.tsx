/**
 * Task management → Settings (owner / admin, permission `settings.erp`). Each settings section is a card, saved as soon as it changes.
 */
import React from 'react';
import { SettingsIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import ErpZaloNotifySettings from './ErpZaloNotifySettings';

export default function ErpSettingsPage() {
  return (
    <div className="h-full overflow-auto bg-background">
      <div className="mx-auto max-w-3xl space-y-6 p-6">
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-primary"><SettingsIcon className="size-4" /></span>
          <div className="min-w-0">
            <h2 className="truncate text-15 font-semibold text-foreground">{tr('Cài đặt')}</h2>
            <p className="truncate text-13 text-muted-foreground">{tr('Tuỳ chọn cho quản lý công việc, lưu ngay khi đổi.')}</p>
          </div>
        </div>
        <ErpZaloNotifySettings />
      </div>
    </div>
  );
}
