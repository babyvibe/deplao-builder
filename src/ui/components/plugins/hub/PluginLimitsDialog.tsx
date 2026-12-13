/**
 * Shared limits for all apps (previously under Settings → API → Advanced): number of apps enabled at the same time,
 * requests/minute per app. Saved through api:settings like the other API settings.
 */
import React, { useEffect, useState } from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { Spinner } from '@/components/common/PageLoading';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogHeader,
  DialogTitle,
  NumberInput,
} from '@/components/ui';
import { tr } from '../../../../shared/i18n';

export const PLUGIN_LIMITS: Array<{ key: string; label: string; hint: string; min: number; unit?: string }> = [
  { key: 'plugins_max_enabled', label: tr('Số ứng dụng bật cùng lúc tối đa'), hint: tr('Ứng dụng có phần chạy nền dùng tiến trình riêng, tốn RAM.'), min: 1 },
  { key: 'plugins_rate_limit_per_min', label: tr('Request/phút cho mỗi ứng dụng'), hint: tr('Chặn ứng dụng lỗi gọi API liên tục. 0 = không giới hạn.'), min: 0, unit: tr('/phút') },
];

export default function PluginLimitsDialog({ onClose }: { onClose: () => void }) {
  const showNotification = useAppStore(s => s.showNotification);
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const res = await ipc.api?.status();
      const v: Record<string, string> = {};
      for (const def of PLUGIN_LIMITS) v[def.key] = res?.settings?.[def.key] ?? res?.defaults?.[def.key] ?? '';
      setValues(v);
      setSaved(v);
    })();
  }, []);

  const save = async (key: string, min: number) => {
    if (!values) return;
    const n = Math.floor(Number(values[key]));
    if (!Number.isFinite(n) || n < min) {
      showNotification(tr('Tối thiểu {{min}}', { min }), 'error');
      setValues(prev => ({ ...prev!, [key]: saved[key] }));
      return;
    }
    if (String(n) === saved[key]) return;
    setSaving(key);
    try {
      const res = await ipc.api!.setSetting(key, String(n));
      if (!res.success) { showNotification(res.error || tr('Lưu thất bại'), 'error'); return; }
      setSaved(prev => ({ ...prev, [key]: String(n) }));
      showNotification(tr('Đã lưu'), 'success');
    } finally {
      setSaving(null);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size="sm">
      <DialogHeader>
        <DialogTitle>{tr('Giới hạn chung cho ứng dụng')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        {!values ? (
          <div className="flex justify-center py-6"><Spinner /></div>
        ) : (
          PLUGIN_LIMITS.map(def => (
            <div key={def.key} className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm text-foreground">{def.label}</p>
                <p className="text-13 text-subtle-foreground">{def.hint}</p>
              </div>
              <NumberInput
                group={false}
                suffix={def.unit}
                aria-label={def.label}
                className="w-40 flex-shrink-0 text-right"
                value={values[def.key]}
                disabled={saving === def.key}
                onChange={digits => setValues(prev => ({ ...prev!, [def.key]: digits }))}
                onBlur={() => save(def.key, def.min)}
                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              />
            </div>
          ))
        )}
      </DialogBody>
    </Dialog>
  );
}
