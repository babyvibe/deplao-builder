/**
 * Hands a group or channel over to someone else. Telegram is asked first whether that is possible at all; only then the two-step
 * password is needed. The password lives in this dialog until it is sent once, and is never kept.
 */
import React, { useRef, useState } from 'react';
import {
  Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Input,
} from '@/components/ui';
import { tr } from '../../../../../shared/i18n';
import { Notice } from '../quick/TelegramUi';
import { personName, type ReadyManageView } from './manageUi';
import { notify, type ManagedPerson } from './memberActions';

export default function TransferOwnershipDialog({ view, person, onClose, onDone }: {
  view: ReadyManageView;
  person: ManagedPerson;
  onClose: () => void;
  onDone: () => void;
}) {
  const { accountId, chatId, api, settings } = view;
  const channel = settings.peerType === 'channel';
  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const passwordRef = useRef<HTMLInputElement>(null);
  const name = personName(person);

  const send = async () => {
    if (askPassword && !password) {
      setPasswordError(tr('Nhập mật khẩu'));
      passwordRef.current?.focus();
      return;
    }
    setBusy(true);
    setError('');
    setPasswordError('');
    try {
      const res = await api.transferOwnership!({ accountId, chatId, userId: person.id, ...(askPassword ? { password } : {}) });
      setPassword('');
      if (res?.success) {
        notify(tr('Đã chuyển quyền sở hữu cho {{name}}', { name }));
        onDone();
        return;
      }
      if (res?.code === 'PASSWORD_NEEDED') setAskPassword(true);
      else if (res?.code === 'PASSWORD_WRONG') {
        setPasswordError(res.error || tr('Mật khẩu không đúng'));
        passwordRef.current?.focus();
      } else setError(res?.error || tr('Không chuyển được quyền sở hữu'));
    } catch (err: any) {
      setPassword('');
      setError(err?.message || tr('Không chuyển được quyền sở hữu'));
    }
    setBusy(false);
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="md" closeOnOverlay={!busy} closeOnEscape={!busy}>
      <DialogHeader>
        <DialogTitle className="min-w-0 break-words">
          {channel ? tr('Chuyển kênh cho {{name}}?', { name }) : tr('Chuyển nhóm cho {{name}}?', { name })}
        </DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {channel
            ? tr('{{name}} sẽ là chủ kênh "{{title}}" và có toàn quyền. Bạn thành quản trị viên, muốn lấy lại phải do người đó chuyển.', { name, title: settings.title })
            : tr('{{name}} sẽ là chủ nhóm "{{title}}" và có toàn quyền. Bạn thành quản trị viên, muốn lấy lại phải do người đó chuyển.', { name, title: settings.title })}
        </p>
        {askPassword && (
          <FormField label={tr('Mật khẩu xác minh 2 bước')} htmlFor="tg-transfer-password" error={passwordError}
            hint={tr('Mật khẩu của tài khoản Telegram này. Deplao chỉ gửi cho Telegram, không lưu lại.')}>
            <Input id="tg-transfer-password" ref={passwordRef} type="password" autoFocus autoComplete="off" value={password}
              onChange={(event) => { setPassword(event.target.value); setPasswordError(''); }}
              onKeyDown={(event) => { if (event.key === 'Enter' && !busy) void send(); }} />
          </FormField>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose} disabled={busy}>{tr('Huỷ')}</Button>
        <Button variant={askPassword ? 'destructive' : 'primary'} loading={busy} onClick={() => void send()}>
          {askPassword ? tr('Chuyển quyền sở hữu') : tr('Tiếp')}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
