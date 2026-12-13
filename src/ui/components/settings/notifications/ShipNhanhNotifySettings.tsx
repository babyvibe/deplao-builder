/**
 * Per-machine Ship Nhanh notification switches: in-app toast and OS popup (lib/integrations/nhanhship/notify keys).
 * Shown only while the shop is connected; the store is the same one the top-bar button uses.
 * Used in Settings → Notifications (inside InAppNotifySettings) and in the Ship Center's Settings section.
 */
import React, { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { Switch } from '@/components/ui';
import { BellIcon, MonitorIcon } from '@/components/common/icons';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { readShipNotifyPrefs, writeShipNotifyPref, type ShipNotifyPrefs } from '@/lib/integrations/nhanhship/notify';
import { tr } from '../../../../shared/i18n';

export interface ShipNhanhNotifySettingsProps {
  /** Rows without the outer padding of the Settings section. */
  compact?: boolean;
  className?: string;
}

export default function ShipNhanhNotifySettings({ compact = false, className }: ShipNhanhNotifySettingsProps) {
  const status = useNhanhShipStore((s) => s.state?.status);
  const refresh = useNhanhShipStore((s) => s.refresh);
  const [prefs, setPrefs] = useState<ShipNotifyPrefs>(() => readShipNotifyPrefs());

  useEffect(() => { void refresh(); }, [refresh]);

  // Connected shop only; a shop without Ship Nhanh never sees the row.
  if (status !== 'connected') return null;

  const toggle = (kind: keyof ShipNotifyPrefs, on: boolean) => {
    writeShipNotifyPref(kind, on);
    setPrefs((current) => ({ ...current, [kind]: on }));
  };

  const rows: Array<{ key: keyof ShipNotifyPrefs; label: string; hint: string; icon: React.ReactNode }> = [
    {
      key: 'toast',
      label: tr('Thông báo trong app'),
      hint: tr('Thẻ ở góc trên khi đơn đổi trạng thái'),
      icon: <BellIcon className="h-4 w-4" />,
    },
    {
      key: 'os',
      label: tr('Thông báo hệ điều hành'),
      hint: tr('Popup của Windows / macOS khi cửa sổ đang ẩn'),
      icon: <MonitorIcon className="h-4 w-4" />,
    },
  ];

  return (
    <div className={cn('space-y-0.5', !compact && 'mt-1 border-t border-border/60 pt-1', className)}>
      {rows.map((row) => (
        <div key={row.key} className={cn('flex items-center gap-3 rounded-lg', compact ? 'px-1 py-1.5' : 'px-2 py-2')}>
          <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-sky-500/10 text-sky-700 dark:text-sky-400">
            {row.icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[0.8125rem] font-medium text-foreground">{row.label}</span>
            <span className="block text-[0.6875rem] leading-4 text-muted-foreground">{row.hint}</span>
          </span>
          <Switch
            size="sm"
            checked={prefs[row.key]}
            onCheckedChange={(on) => toggle(row.key, on)}
            aria-label={row.label}
          />
        </div>
      ))}
    </div>
  );
}
