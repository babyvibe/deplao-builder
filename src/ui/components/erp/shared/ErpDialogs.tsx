import { useEffect, useRef, useState } from 'react';
import { tr } from '../../../../shared/i18n';
import { Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, Input } from '@/components/ui';

// ─── Confirm Dialog ────────────────────────────────────────────────────────────

interface ConfirmDialogProps {
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel?: string;
  danger?: boolean;
}

export function ConfirmDialog({ message, onConfirm, onCancel, confirmLabel = tr('Xác nhận'), danger = true }: ConfirmDialogProps) {
  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel(); }} size="sm" aria-label={message}>
      <DialogBody>
        <p className="text-sm text-foreground leading-relaxed">{message}</p>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onCancel}>{tr('Huỷ')}</Button>
        <Button variant={danger ? 'destructive' : 'primary'} onClick={onConfirm}>{confirmLabel}</Button>
      </DialogFooter>
    </Dialog>
  );
}

// ─── Prompt Dialog ─────────────────────────────────────────────────────────────

interface PromptDialogProps {
  title: string;
  placeholder?: string;
  defaultValue?: string;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

export function PromptDialog({ title, placeholder = '', defaultValue = '', onConfirm, onCancel }: PromptDialogProps) {
  const [value, setValue] = useState(defaultValue);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, []);

  const validate = () => {
    const msg = value.trim() ? '' : tr('Không để trống');
    setError(msg);
    return !msg;
  };
  const handleSubmit = () => {
    if (!validate()) { inputRef.current?.focus(); return; }
    onConfirm(value.trim());
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel(); }} size="sm" dirty={value !== defaultValue}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <Input
          ref={inputRef}
          value={value}
          invalid={!!error}
          onChange={e => setValue(e.target.value)}
          onBlur={() => { if (value) validate(); }}
          onKeyDown={e => { if (e.key === 'Enter') handleSubmit(); }}
          placeholder={placeholder}
        />
        {error && <p className="mt-2 text-13 text-destructive">{error}</p>}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onCancel}>{tr('Huỷ')}</Button>
        <Button onClick={handleSubmit}>OK</Button>
      </DialogFooter>
    </Dialog>
  );
}
