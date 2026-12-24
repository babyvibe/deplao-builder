/**
 * Cài đặt → Hội thoại: anti-peeking (blur names, pictures, the latest message and the messages until the pointer is over them),
 * the statuses this machine sends to the other side ("đang soạn tin", "đã xem"), message text size, message translation, the
 * chat wallpaper and the keyboard shortcuts of the chat: kept on this machine (store/chat/chatDisplayStore; a wallpaper picture is copied into the
 * app data folder by chat:pickWallpaper). "AI trả lời xong thì để chưa đọc" is kept by the main process (workflows and the
 * API read it there: services/chat/unread/markedUnread), on the Boss for employees.
 */
import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import ipc from '@/lib/ipc';
import { cn } from '@/lib/cn';
import { Select, Switch } from '@/components/ui';
import { ImageIcon } from '@/components/common/icons';
import { useAppStore } from '@/store/app/appStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import {
  CHAT_WALLPAPER_PRESETS, MESSAGE_SCALE_OPTIONS, PRIVACY_KEYS, type ChatDisplayPrefs, type ChatWallpaperPreset, type PrivacyKey,
  useChatDisplayStore,
} from '@/store/chat/chatDisplayStore';
import { TRANSLATE_LANGUAGES } from '@/lib/chat/translate/messageTranslation';
import { SettingsPage, SettingsRow, SettingsSection } from '../settingsUi';
import { tr, trc } from '../../../../shared/i18n';

const PRIVACY_ROWS: { key: PrivacyKey; title: string; description: string }[] = [
  { key: 'hidePreview', title: tr('Ẩn tin nhắn gần nhất'), description: tr('Dòng tin cuối trong danh sách hội thoại và kết quả tìm kiếm.') },
  { key: 'hideMessages', title: tr('Ẩn tin nhắn trong cuộc trò chuyện'), description: tr('Tin trong khung chat, tin ghim, ảnh, file và link ở khung bên phải.') },
  { key: 'hideAvatars', title: tr('Ẩn ảnh đại diện'), description: tr('Ảnh của người và nhóm.') },
  { key: 'hideNames', title: tr('Ẩn tên cuộc trò chuyện'), description: tr('Tên hội thoại, tên người gửi, số điện thoại và ngày sinh.') },
];

const WALLPAPER_NAMES: Record<ChatWallpaperPreset, string> = {
  dots: tr('Chấm bi'),
  grid: tr('Ô lưới'),
  waves: tr('Gợn sóng'),
  mint: tr('Bạc hà'),
  sunset: tr('Hoàng hôn'),
  night: tr('Bầu trời đêm'),
};

/** One wallpaper choice: a small picture of the look and its name under it. */
function WallpaperTile({ label, active, onSelect, children }: {
  label: string;
  active: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onSelect}
      className="press flex w-20 flex-col items-center gap-1 rounded-lg text-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className={cn('block h-14 w-20 overflow-hidden rounded-lg border-2', active ? 'border-primary' : 'border-border hover:border-border-strong')}>
        {children}
      </span>
      <span className={cn('max-w-full truncate', active ? 'font-medium text-foreground' : 'text-muted-foreground')}>{label}</span>
    </button>
  );
}

/** None, the built-in looks, the picture chosen before, and a button to choose a picture from the computer. */
function WallpaperPicker() {
  const { wallpaper, wallpaperImage, setPrefs } = useChatDisplayStore(useShallow(s => ({
    wallpaper: s.wallpaper, wallpaperImage: s.wallpaperImage, setPrefs: s.setPrefs,
  })));
  const [busy, setBusy] = React.useState(false);
  const notify = useAppStore(s => s.showNotification);

  const pick = async () => {
    if (!ipc.chat?.pickWallpaper || busy) return;
    setBusy(true);
    try {
      const res = await ipc.chat.pickWallpaper();
      if (res?.success && res.url) setPrefs({ wallpaper: 'image', wallpaperImage: res.url });
      else if (!res?.success) notify(res?.error || tr('Không đọc được ảnh'), 'error');
    } catch {
      notify(tr('Không đọc được ảnh'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="radiogroup" aria-label={tr('Hình nền hội thoại')} className="flex flex-wrap gap-3">
      <WallpaperTile label={tr('Mặc định')} active={!wallpaper} onSelect={() => setPrefs({ wallpaper: '' })}>
        <span className="block h-full w-full bg-background" />
      </WallpaperTile>
      {CHAT_WALLPAPER_PRESETS.map(preset => (
        <WallpaperTile key={preset} label={WALLPAPER_NAMES[preset]} active={wallpaper === preset} onSelect={() => setPrefs({ wallpaper: preset })}>
          <span className="chat-wp-swatch block h-full w-full" data-wp={preset} />
        </WallpaperTile>
      ))}
      {wallpaperImage && (
        <WallpaperTile label={tr('Ảnh của bạn')} active={wallpaper === 'image'} onSelect={() => setPrefs({ wallpaper: 'image' })}>
          <img src={wallpaperImage} alt="" className="h-full w-full object-cover" draggable={false} />
        </WallpaperTile>
      )}
      <button
        type="button"
        onClick={pick}
        disabled={busy || !ipc.chat?.pickWallpaper}
        className="press flex w-20 flex-col items-center gap-1 rounded-lg text-11 text-muted-foreground hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex h-14 w-20 items-center justify-center rounded-lg border-2 border-dashed border-border">
          <ImageIcon className="h-5 w-5" />
        </span>
        <span>{wallpaperImage ? tr('Đổi ảnh…') : tr('Ảnh từ máy…')}</span>
      </button>
    </div>
  );
}

/** Keys shown as keyboard keys. */
function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {keys.map(k => <kbd key={k} className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-11 text-foreground">{k}</kbd>)}
    </span>
  );
}

/** "AI trả lời xong thì để chưa đọc": null while loading (the switch waits), hidden on an employee machine (the Boss decides). */
function useAiReplyUnread(): [boolean | null, (on: boolean) => void] {
  const employee = useEmployeeStore(s => s.mode === 'employee');
  const [value, setValue] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    if (employee) return;
    let alive = true;
    ipc.chat?.getPrefs()
      .then(res => { if (alive && res?.success && res.prefs) setValue(res.prefs.aiReplyMarksUnread); })
      .catch(() => {});
    return () => { alive = false; };
  }, [employee]);
  const set = React.useCallback((on: boolean) => {
    setValue(on);
    ipc.chat?.setPrefs({ aiReplyMarksUnread: on })
      .then(res => {
        if (res?.success && res.prefs) setValue(res.prefs.aiReplyMarksUnread);
        else useAppStore.getState().showNotification(tr('Không lưu được cài đặt'), 'error');
      })
      .catch(() => useAppStore.getState().showNotification(tr('Không lưu được cài đặt'), 'error'));
  }, []);
  return [employee ? null : value, set];
}

export default function ChatSettings() {
  const [aiReplyUnread, setAiReplyUnread] = useAiReplyUnread();
  const prefs = useChatDisplayStore(useShallow(s => ({
    hidePreview: s.hidePreview, hideMessages: s.hideMessages, hideAvatars: s.hideAvatars, hideNames: s.hideNames,
    hideTyping: s.hideTyping, hideSeen: s.hideSeen, messageScale: s.messageScale, dragSelect: s.dragSelect, wallpaper: s.wallpaper,
    wallpaperImage: s.wallpaperImage, autoTranslate: s.autoTranslate, translateLang: s.translateLang,
  })));
  const setPrefs = useChatDisplayStore(s => s.setPrefs);
  const set = (patch: Partial<ChatDisplayPrefs>) => setPrefs(patch);
  const anyHidden = PRIVACY_KEYS.some(k => prefs[k]);
  // Account that gets a new message jumps to the top of the account list (on by default, saved on this machine at once)
  const accountAutoBump = useAppStore(s => s.accountAutoBump);
  const setAccountAutoBump = useAppStore(s => s.setAccountAutoBump);

  return (
    <SettingsPage title={tr('Hội thoại')}>
      <SettingsSection
        title={tr('Chống nhìn trộm')}
        description={tr('Làm mờ, rê chuột vào để xem.')}
        footer={<span className="inline-flex flex-wrap items-center gap-1.5">{tr('Bật hoặc tắt nhanh tất cả:')} <Keys keys={['Ctrl', 'Shift', 'H']} /></span>}
      >
        {PRIVACY_ROWS.map(row => (
          <SettingsRow
            key={row.key}
            title={row.title}
            description={row.description}
            control={<Switch aria-label={row.title} checked={prefs[row.key]} onCheckedChange={(v) => set({ [row.key]: v })} />}
          />
        ))}
        {anyHidden && (
          <div className="py-2.5 text-xs text-muted-foreground">{tr('Đang che. Thông báo trên màn hình cũng ẩn nội dung tin.')}</div>
        )}
      </SettingsSection>

      <SettingsSection
        title={tr('Trạng thái gửi cho người khác')}
        footer={tr('Deplao không gửi "Đã nhận". Điện thoại của bạn vẫn gửi trạng thái theo cài đặt của ứng dụng trên điện thoại.')}
      >
        <SettingsRow
          title={tr('Ẩn "Đang soạn tin"')}
          description={tr('Người bên kia không thấy bạn đang gõ.')}
          control={<Switch aria-label={tr('Ẩn "Đang soạn tin"')} checked={prefs.hideTyping} onCheckedChange={(v) => set({ hideTyping: v })} />}
        />
        <SettingsRow
          title={tr('Ẩn "Đã xem"')}
          description={tr('Đọc tin không báo đã xem cho người gửi. Trong Deplao hội thoại vẫn tính là đã đọc.')}
          control={<Switch aria-label={tr('Ẩn "Đã xem"')} checked={prefs.hideSeen} onCheckedChange={(v) => set({ hideSeen: v })} />}
        />
      </SettingsSection>

      {aiReplyUnread !== null && (
        <SettingsSection title={tr('AI trả lời thay bạn')}>
          <SettingsRow
            title={tr('AI trả lời xong thì để chưa đọc')}
            description={tr('Workflow có bước AI, plugin trợ lý AI: hội thoại vừa được trả lời hiện như tin chưa đọc để bạn xem lại.')}
            control={<Switch aria-label={tr('AI trả lời xong thì để chưa đọc')} checked={aiReplyUnread} onCheckedChange={setAiReplyUnread} />}
          />
        </SettingsSection>
      )}

      <SettingsSection title={tr('Danh sách tài khoản')}>
        <SettingsRow
          title={tr('Tài khoản có tin mới tự lên đầu')}
          description={tr('Khi có trên 5 tài khoản, tài khoản vừa nhận tin mới được đưa lên đầu danh sách.')}
          control={<Switch aria-label={tr('Tài khoản có tin mới tự lên đầu')} checked={accountAutoBump !== false} onCheckedChange={setAccountAutoBump} />}
        />
      </SettingsSection>

      <SettingsSection title={trc('tên mục', 'Tin nhắn')}>
        <SettingsRow
          title={tr('Cỡ chữ tin nhắn')}
          description={tr('Chỉ chữ trong khung chat. Cỡ chữ cả ứng dụng ở Giao diện.')}
          control={
            <Select
              aria-label={tr('Cỡ chữ tin nhắn')}
              value={String(prefs.messageScale)}
              onChange={e => set({ messageScale: Number(e.target.value) })}
              wrapperClassName="w-40"
            >
              {MESSAGE_SCALE_OPTIONS.map(v => (
                <option key={v} value={String(v)}>{v === 1 ? tr('Mặc định') : `${Math.round(v * 100)}%`}</option>
              ))}
            </Select>
          }
        />
        <SettingsRow
          title={tr('Kéo chuột để chọn nhiều tin')}
          description={tr('Giữ chuột và kéo qua các tin để chọn. Tắt thì kéo chuột chỉ bôi đen chữ, chọn nhiều tin bằng "Chọn tin nhắn" trong menu tin.')}
          control={<Switch aria-label={tr('Kéo chuột để chọn nhiều tin')} checked={prefs.dragSelect} onCheckedChange={(v) => set({ dragSelect: v })} />}
        />
      </SettingsSection>

      <SettingsSection
        title={tr('Dịch tin nhắn')}
        footer={tr('Bấm chuột phải vào tin, chọn Dịch. Khi dịch, chữ của tin được gửi tới Google Dịch.')}
      >
        <SettingsRow
          title={tr('Dịch sang')}
          control={
            <Select
              aria-label={tr('Dịch sang')}
              value={prefs.translateLang}
              onChange={e => set({ translateLang: e.target.value })}
              wrapperClassName="w-48"
            >
              {TRANSLATE_LANGUAGES.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}
            </Select>
          }
        />
        <SettingsRow
          title={tr('Tự dịch tin đến')}
          description={tr('Tin nhận được trong hội thoại đang mở, khi khác ngôn ngữ trên.')}
          control={<Switch aria-label={tr('Tự dịch tin đến')} checked={prefs.autoTranslate} onCheckedChange={(v) => set({ autoTranslate: v })} />}
        />
      </SettingsSection>

      <SettingsSection
        title={tr('Hình nền hội thoại')}
        flush
        bodyClassName="p-4"
        footer={prefs.wallpaperImage ? (
          <span className="inline-flex flex-wrap items-center gap-x-2">
            {tr('Ảnh được chép vào thư mục dữ liệu của Deplao trên máy này.')}
            <button
              type="button"
              className="font-medium text-primary hover:underline"
              onClick={() => {
                set({ wallpaperImage: '', ...(prefs.wallpaper === 'image' ? { wallpaper: '' } : {}) });
                ipc.chat?.clearWallpaper().catch(() => {});
              }}
            >
              {tr('Bỏ ảnh')}
            </button>
          </span>
        ) : undefined}
      >
        <WallpaperPicker />
      </SettingsSection>

      <SettingsSection title={tr('Phím tắt')} flush bodyClassName="px-4 py-2">
        <ul className="divide-y divide-border/60 text-sm">
          {[
            { keys: ['Ctrl', 'Shift', 'H'], text: tr('Che hoặc hiện nhanh nội dung') },
            { keys: ['Ctrl', 'Shift', 'N'], text: tr('Nhắn tin nhanh') },
            { keys: ['Ctrl', 'Tab'], text: tr('Đổi tài khoản') },
            { keys: ['Ctrl', 'Shift', 'L'], text: tr('Khoá ứng dụng (khi đã bật khoá)') },
          ].map(row => (
            <li key={row.keys.join('+')} className="flex items-center justify-between gap-4 py-2">
              <span className="text-foreground">{row.text}</span>
              <Keys keys={row.keys} />
            </li>
          ))}
        </ul>
      </SettingsSection>
    </SettingsPage>
  );
}
