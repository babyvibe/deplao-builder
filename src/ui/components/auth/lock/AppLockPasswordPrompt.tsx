/**
 * Asks again for the screen lock password before a sensitive action (e.g. resetting the hidden conversation PIN for Zalo, SRS FR-ZL03.7). If the screen lock is not on, let it pass. A wrong password counts toward the same counter / wait time as the lock screen (lockScreen:verify in main).
 *
 *   if (!(await confirmAppLockPassword('Đặt lại mã PIN hội thoại ẩn'))) return;
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import ipc from '@/lib/ipc';
import { LockIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from '@/components/ui';

/** Dialog exit time (ui-motion: 150 ms); the prompt unmounts after it has closed. */
const EXIT_MS = 150;

function AppLockPasswordPrompt({ reason, onDone, onCancel }: { reason: string; onDone: () => void; onCancel: () => void }) {
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [open, setOpen] = React.useState(true);
  const inputRef = React.useRef<HTMLInputElement>(null);

  // Close the dialog first so it animates out, then report the result.
  const finish = (done: () => void) => {
    setOpen(false);
    window.setTimeout(done, EXIT_MS);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!password) {
      setError(tr('Nhập mật khẩu khoá màn hình.'));
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await ipc.lockScreen?.verify({ password });
      if (res?.success) finish(onDone);
      else setError(res?.error || tr('Sai mật khẩu'));
    } catch (err: any) {
      setError(err?.message || tr('Không kiểm được mật khẩu'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) finish(onCancel); }} size="sm" dirty={password !== ''}>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LockIcon className="size-5 text-muted-foreground" />
            {tr('Nhập mật khẩu khoá màn hình')}
          </DialogTitle>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          <p className="text-13 leading-relaxed text-muted-foreground">{reason}</p>
          <Input ref={inputRef} type="password" autoFocus autoComplete="off" value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-label={tr('Mật khẩu khoá màn hình')} invalid={!!error}
            className="w-full" />
          {error && <p role="alert" className="text-13 text-destructive">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => finish(onCancel)}>{tr('Huỷ')}</Button>
          <Button type="submit" loading={busy}>{tr('Tiếp tục')}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/** true = the screen lock is not on, or the correct password was entered; if reading the status fails, still ask. */
export async function confirmAppLockPassword(reason: string): Promise<boolean> {
  const lock = ipc.lockScreen;
  if (!lock) return true;
  const status = await lock.status().catch(() => null);
  if (status?.success && !status.enabled) return true;
  return new Promise((resolve) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const close = (result: boolean) => {
      root.unmount();
      container.remove();
      resolve(result);
    };
    root.render(<AppLockPasswordPrompt reason={reason} onDone={() => close(true)} onCancel={() => close(false)} />);
  });
}
