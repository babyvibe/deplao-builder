import React from 'react';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import ipc, { buildZaloAuth } from '@/lib/ipc';
import type { PinnedNote } from '../messages/PinnedMessages';
import { tr, appLocale } from '../../../../shared/i18n';
import {
  Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Switch, Textarea,
} from '@/components/ui';

// ─── NoteViewModal ────────────────────────────────────────────────────────────
/**
 * Zalo group note (the group board, every member sees it): view a pinned note, create or edit one. Notes kept only in Deplao
 * live in the conversation notes panel (components/chat/notes).
 */
export function NoteViewModal({ topicId, initialTitle, groupId, onClose, onNotePinned, creatorName, createTime, activeAccountId: activeAccountIdProp }: {
  topicId?: string;
  initialTitle: string;
  groupId: string;
  onClose: () => void;
  onNotePinned?: (note: PinnedNote) => void;
  creatorName?: string;
  createTime?: number;
  activeAccountId?: string;
}) {
  const { getActiveAccount } = useAccountStore();
  // 'view' mode when opening an existing note, 'edit' mode when creating or editing
  const [mode, setMode] = React.useState<'view' | 'edit'>(topicId ? 'view' : 'edit');
  const [title, setTitle] = React.useState(initialTitle);
  const [pinAct, setPinAct] = React.useState(!!topicId);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const { showNotification } = useAppStore();
  const isEdit = !!topicId;

  const getAuth = () => {
    const acc = getActiveAccount();
    if (!acc) return null;
    return buildZaloAuth(acc, activeAccountIdProp);
  };

  const handleSave = async () => {
    const trimmed = title.trim();
    if (!trimmed) { setError(tr('Tiêu đề không được để trống')); return; }
    const auth = getAuth();
    if (!auth) return;
    setSaving(true);
    setError('');
    try {
      let res: any;
      if (isEdit && topicId) {
        res = await ipc.zalo?.editNote({ auth, groupId, topicId, title: trimmed, pinAct });
      } else {
        res = await ipc.zalo?.createNote({ auth, groupId, title: trimmed, pinAct });
      }
      if (res?.success === false) {
        setError(res.error || tr('Thao tác thất bại'));
        return;
      }
      if (pinAct && onNotePinned) {
        const noteId = res?.response?.id || res?.response?.topicId || topicId || String(Date.now());
        onNotePinned({
          topicId: String(noteId),
          title: trimmed,
          creatorId: '',
          createTime: Date.now(),
          editTime: Date.now(),
        });
      }
      showNotification(isEdit ? tr('Đã cập nhật ghi chú') : tr('Đã tạo ghi chú'), 'success');
      onClose();
    } catch (e: any) {
      setError(e.message || tr('Lỗi không xác định'));
    } finally {
      setSaving(false);
    }
  };

  // ── Format create time ──
  const formatNoteTime = (ts?: number): string => {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const hm = d.toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' });
    return isToday ? tr('{{hm}} Hôm nay', { hm }) : d.toLocaleDateString(appLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' }) + ` ${hm}`;
  };

  // Esc, overlay and X close the dialog; the edit mode asks first when the text was changed.
  return (
    <Dialog
      open
      onOpenChange={open => { if (!open) onClose(); }}
      size="sm"
      dirty={mode === 'edit' && title !== initialTitle}
    >
      <DialogHeader className="border-b border-border">
        <DialogTitle className="text-base">{tr('Ghi chú nhóm Zalo')}</DialogTitle>
        <DialogClose />
      </DialogHeader>

      {mode === 'view' ? (
        <>
          <DialogBody className="min-h-[7.5rem]">
            {(creatorName || createTime) && (
              <p className="text-xs text-muted-foreground text-center">
                {creatorName ? tr('Tạo bởi {{creatorName}}', { creatorName }) : tr('Ghi chú')}
                {createTime ? ` - ${formatNoteTime(createTime)}` : ''}
              </p>
            )}
            <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap">{title || <span className="text-muted-foreground italic">{tr('Không có nội dung')}</span>}</p>
          </DialogBody>
          <DialogFooter className="items-center gap-3 border-t border-border/50 pt-2">
            <Button variant="secondary" size="icon" onClick={() => { navigator.clipboard.writeText(title).catch(() => {}); showNotification(tr('Đã sao chép'), 'success'); }}
              aria-label={tr('Sao chép')} title={tr('Sao chép')}>
              <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="9" y="9" width="13" height="13" rx="2"/>
                <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
              </svg>
            </Button>
            <Button variant="secondary" onClick={onClose} className="flex-1">{tr('Đóng')}</Button>
            <Button onClick={() => setMode('edit')} className="flex-1">{tr('Chỉnh sửa')}</Button>
          </DialogFooter>
        </>
      ) : (
        <>
          <DialogBody className="gap-4">
            <FormField label={tr('Nội dung ghi chú')} htmlFor="note-content" error={error || undefined}>
              <Textarea id="note-content" autoFocus value={title} onChange={e => { setTitle(e.target.value); setError(''); }}
                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleSave(); }}
                placeholder={tr('Nhập nội dung ghi chú...')} rows={4}
                className="w-full resize-none" />
            </FormField>
            <Switch
              checked={pinAct}
              onCheckedChange={setPinAct}
              label={tr('Ghim ghi chú')}
              description={tr('Hiển thị ở đầu hội thoại')}
            />
          </DialogBody>
          <DialogFooter className="gap-3">
            <Button variant="secondary" onClick={() => isEdit ? setMode('view') : onClose()} className="flex-1">{tr('Huỷ')}</Button>
            <Button onClick={handleSave} disabled={!title.trim()} loading={saving} className="flex-1">
              {isEdit ? tr('Lưu thay đổi') : tr('Tạo ghi chú')}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  );
}
