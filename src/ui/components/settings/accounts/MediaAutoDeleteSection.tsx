/**
 * "Tự động xoá media" (Auto-delete media) of one account, always open (every channel has it). Reads the config when the
 * account opens (app_settings on this machine only). On / off and the number of days are saved with the button, not
 * by themselves: saving while on cleans the old files up at once.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { extractApiError } from '@/lib/app/apiError';
import { FolderIcon } from '@/components/common/icons';
import { Button, Checkbox, NumberInput } from '@/components/ui';
import { AccountSettingSection } from './AccountSettingSection';
import { tr } from '../../../../shared/i18n';

type MediaConfig = { enabled: boolean; days: number };
type MediaDraft = { enabled: boolean; days: string };

const DEFAULT_MEDIA: MediaConfig = { enabled: false, days: 30 };
const toDraft = (config: MediaConfig): MediaDraft => ({ enabled: config.enabled, days: String(config.days) });
/** Number of days 1–365; if the field is empty or the input is invalid, keep the saved number. */
const clampDays = (text: string, fallback: number) => {
  const n = parseInt(text, 10);
  return Number.isFinite(n) ? Math.min(365, Math.max(1, n)) : fallback;
};

export default function MediaAutoDeleteSection({ accountId }: { accountId: string }) {
  const showNotification = useAppStore((s) => s.showNotification);
  const daysId = useId();
  // saved = the config currently saved (null while not yet read / on read error), draft = being edited
  const [saved, setSaved] = useState<MediaConfig | null>(null);
  const [draft, setDraft] = useState<MediaDraft>(() => toDraft(DEFAULT_MEDIA));
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const mySeq = ++loadSeq.current;
    setLoadError('');
    try {
      const res = await ipc.login?.getMediaAutoDelete(accountId);
      if (mySeq !== loadSeq.current) return;
      if (res?.success) {
        const config = res.config ? { enabled: !!res.config.enabled, days: Number(res.config.days) || DEFAULT_MEDIA.days } : DEFAULT_MEDIA;
        setSaved(config);
        setDraft(toDraft(config));
      } else {
        setLoadError(extractApiError(res, tr('Không đọc được cấu hình')));
      }
    } catch (err: any) {
      if (mySeq === loadSeq.current) setLoadError(err?.message || tr('Không đọc được cấu hình'));
    }
  }, [accountId]);

  useEffect(() => {
    void load();
    return () => { loadSeq.current++; };
  }, [load]);

  const draftDays = clampDays(draft.days, saved?.days ?? DEFAULT_MEDIA.days);
  const dirty = !!saved && (draft.enabled !== saved.enabled || draftDays !== saved.days);

  const save = async () => {
    if (!saved || saving) return;
    setSaving(true);
    try {
      const res = await ipc.login?.setMediaAutoDelete(accountId, draft.enabled, draftDays);
      if (res?.success) {
        const config = res.config ?? { enabled: draft.enabled, days: draftDays };
        setSaved(config);
        setDraft(toDraft(config));
        showNotification(res.message || tr('Đã lưu cấu hình xoá media'), 'success');
      } else {
        showNotification(extractApiError(res, tr('Lỗi lưu cấu hình')), 'error');
      }
    } catch (err: any) {
      showNotification(err?.message || tr('Lỗi lưu cấu hình'), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AccountSettingSection icon={<FolderIcon className="size-4" />} title={tr('Tự động xoá media')}
      description={tr('Xoá ảnh, video, file trên máy cũ hơn số ngày dưới đây (tin nhắn vẫn giữ)')}>
      {saved ? (
        <div className="space-y-4">
          <Checkbox checked={draft.enabled} disabled={saving} label={tr('Bật tự động xoá')}
            onCheckedChange={(on) => setDraft((d) => ({ ...d, enabled: on }))} />
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={daysId} className="text-sm text-foreground">{tr('Xoá sau')}</label>
              <NumberInput
                id={daysId}
                group={false}
                value={draft.days}
                disabled={!draft.enabled || saving}
                onChange={(digits) => setDraft((d) => ({ ...d, days: digits }))}
                onBlur={() => setDraft((d) => ({ ...d, days: String(clampDays(d.days, saved.days)) }))}
                className="w-24"
              />
              <span className="text-sm text-foreground">{tr('ngày')}</span>
            </div>
            <p className="text-13 leading-relaxed text-muted-foreground">{tr('Tự dọn mỗi ngày lúc 3:00. Lưu khi đang bật thì dọn ngay.')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {dirty && (
              <Button variant="secondary" onClick={() => setDraft(toDraft(saved))} disabled={saving}>{tr('Huỷ')}</Button>
            )}
            <Button onClick={() => void save()} loading={saving} disabled={!dirty && !draft.enabled}>
              {draft.enabled ? tr('Lưu & chạy ngay') : tr('Lưu')}
            </Button>
          </div>
        </div>
      ) : loadError ? (
        <div className="flex flex-wrap items-center gap-2 text-13">
          <span role="alert" className="text-destructive">{loadError}</span>
          <Button variant="ghost" size="sm" onClick={() => void load()}>{tr('Thử lại')}</Button>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-13 text-muted-foreground">
          <div className="size-3 animate-spin rounded-full border-2 border-border-strong border-t-transparent" />
          {tr('Đang tải cấu hình...')}
        </div>
      )}
    </AccountSettingSection>
  );
}
