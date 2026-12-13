/**
 * Cài đặt → Giao diện → Phông chữ: the system font, a Google Fonts family with Vietnamese letters, or any font name (a Google
 * family or one installed on this machine). lib/app/appFont loads it; the line under the title says whether it loaded.
 * Kept on this machine (appStore.fontFamily).
 */
import React from 'react';
import { Button, Input, Select } from '@/components/ui';
import { useAppStore } from '@/store/app/appStore';
import { APP_FONT_CHOICES, applyAppFont, normalizeFontName, type AppFontStatus } from '@/lib/app/appFont';
import { SettingsRow, SettingsSection } from '../settingsUi';
import { tr } from '../../../../shared/i18n';

const OTHER = '__other__';

function statusText(status: AppFontStatus | 'loading', name: string): string {
  switch (status) {
    case 'loading': return tr('Đang tải phông…');
    case 'ready': return tr('Đang dùng {{name}}.', { name });
    case 'local': return tr('Đang dùng {{name}} cài trên máy.', { name });
    case 'missing': return tr('Không tìm thấy phông "{{name}}", đang dùng phông hệ thống.', { name });
    case 'offline': return tr('Chưa tải được phông (mất mạng?), đang dùng phông hệ thống.');
    default: return tr('Phông của hệ thống.');
  }
}

export default function AppFontSetting() {
  const fontFamily = useAppStore(s => s.fontFamily);
  const setFontFamily = useAppStore(s => s.setFontFamily);
  const listed = !fontFamily || (APP_FONT_CHOICES as readonly string[]).includes(fontFamily);
  const [other, setOther] = React.useState(!listed);
  const [draft, setDraft] = React.useState(listed ? '' : fontFamily);
  const [invalid, setInvalid] = React.useState(false);
  const [status, setStatus] = React.useState<AppFontStatus | 'loading'>(fontFamily ? 'loading' : 'default');

  // Status of the font in use: the load App started at launch, or the one a choice here starts (one load per name)
  React.useEffect(() => {
    let alive = true;
    setStatus(fontFamily ? 'loading' : 'default');
    applyAppFont(fontFamily).then(s => { if (alive) setStatus(s); }).catch(() => {});
    return () => { alive = false; };
  }, [fontFamily]);

  const retry = () => {
    setStatus('loading');
    applyAppFont(fontFamily, { retry: true }).then(setStatus).catch(() => {});
  };

  const onPick = (value: string) => {
    setInvalid(false);
    if (value === OTHER) {
      setOther(true);
      return;
    }
    setOther(false);
    setFontFamily(value);
  };

  const submitOther = (e: React.FormEvent) => {
    e.preventDefault();
    const name = normalizeFontName(draft);
    setInvalid(!name || name.length > 48);
    if (name && name.length <= 48) setFontFamily(name);
  };

  return (
    <SettingsSection title={tr('Phông chữ')} footer={tr('Phông tải từ Google Fonts. Mất mạng thì dùng phông hệ thống.')}>
      <SettingsRow
        title={tr('Phông chữ ứng dụng')}
        description={(
          <span className="inline-flex flex-wrap items-center gap-x-2">
            {statusText(status, fontFamily)}
            {status === 'offline' && (
              <button type="button" className="font-medium text-primary hover:underline" onClick={retry}>{tr('Thử lại')}</button>
            )}
          </span>
        )}
        control={
          <Select
            aria-label={tr('Phông chữ ứng dụng')}
            value={other ? OTHER : fontFamily}
            onChange={e => onPick(e.target.value)}
            wrapperClassName="w-56"
          >
            <option value="">{tr('Mặc định của hệ thống')}</option>
            {APP_FONT_CHOICES.map(f => <option key={f} value={f}>{f}</option>)}
            <option value={OTHER}>{tr('Phông khác…')}</option>
          </Select>
        }
      >
        {other && (
          <form className="flex flex-wrap items-center gap-2" onSubmit={submitOther}>
            <Input
              aria-label={tr('Tên phông')}
              value={draft}
              onChange={e => { setDraft(e.target.value); setInvalid(false); }}
              placeholder={tr('Tên phông, vd. Roboto Mono')}
              className="w-64"
              limit={48}
              invalid={invalid}
            />
            <Button type="submit" size="sm" disabled={!draft.trim()}>{tr('Dùng')}</Button>
            {invalid && <span className="text-xs text-destructive">{normalizeFontName(draft).length > 48 ? tr('Tên phông tối đa {{max}} ký tự.', { max: 48 }) : tr('Tên phông chỉ gồm chữ không dấu, số và dấu cách.')}</span>}
          </form>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
