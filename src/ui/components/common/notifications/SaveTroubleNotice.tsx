/**
 * Saving has stopped working (the disk is full, another program keeps the data file, the file is damaged): a card at the top that stays until writes work
 * again or the person closes it. Without it new messages would just not be saved, and nobody would know. The main process decides when to tell
 * (`db:trouble`, DatabaseService.onSaveTrouble).
 */
import { useEffect, useState } from 'react';
import ipc from '@/lib/ipc';
import { AlertIcon } from '@/components/common/icons';
import { Button } from '@/components/ui';
import { tr } from '../../../../shared/i18n';

export type SaveTroubleKind = 'full' | 'io' | 'locked' | 'damaged';

export function saveTroubleText(kind: SaveTroubleKind): { title: string; detail: string } {
  switch (kind) {
    case 'full':
      return {
        title: tr('Ổ đĩa đã đầy'),
        detail: tr('Tin nhắn mới đang không lưu được. Dọn bớt ổ đĩa để Deplao lưu lại bình thường.'),
      };
    case 'locked':
      return {
        title: tr('Chương trình khác đang giữ file dữ liệu của Deplao'),
        detail: tr('Tin nhắn mới đang không lưu được. Tắt phần mềm diệt virus, phần mềm đồng bộ (OneDrive, Google Drive) hoặc bản Deplao khác đang mở cùng dữ liệu.'),
      };
    case 'damaged':
      return {
        title: tr('File dữ liệu bị hỏng một phần'),
        detail: tr('Một số mục có thể không đọc hoặc không lưu được. Chép thư mục dữ liệu ra chỗ khác để giữ lại, rồi khởi động lại Deplao.'),
      };
    default:
      return {
        title: tr('Ổ đĩa báo lỗi'),
        detail: tr('Tin nhắn mới đang không lưu được. Kiểm tra dây cắm và tình trạng ổ đĩa, rồi khởi động lại máy.'),
      };
  }
}

export default function SaveTroubleNotice() {
  const [kind, setKind] = useState<SaveTroubleKind | null>(null);

  useEffect(() => {
    const off = ipc.on?.('db:trouble', (data: { kind?: SaveTroubleKind | null } | null) => {
      // A damaged page stays damaged when other writes work again
      setKind((shown) => data?.kind ?? (shown === 'damaged' ? shown : null));
    });
    return () => off?.();
  }, []);

  if (!kind) return null;
  const { title, detail } = saveTroubleText(kind);
  return (
    <div
      role="alert"
      className="fixed left-1/2 top-12 z-[10000] flex w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 items-start gap-3 rounded-2xl border border-destructive/40 bg-card p-4 shadow-xl"
    >
      <AlertIcon className="mt-0.5 size-5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        <p className="mt-1 text-13 leading-snug text-muted-foreground">{detail}</p>
      </div>
      <Button variant="secondary" size="sm" onClick={() => setKind(null)}>{tr('Đóng')}</Button>
    </div>
  );
}
