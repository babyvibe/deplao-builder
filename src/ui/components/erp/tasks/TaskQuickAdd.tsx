import React, { useRef, useState } from 'react';
import { useErpTaskStore } from '@/store/erp/erpTaskStore';
import type { ErpTaskStatus } from '../../../../models/erp';
import { tr } from '../../../../shared/i18n';
import { Button, Input } from '@/components/ui';

interface Props {
  status: ErpTaskStatus;
  projectId?: string;
  onClose: () => void;
}

export default function TaskQuickAdd({ status, projectId, onClose }: Props) {
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { createTask } = useErpTaskStore();

  const validate = (value: string) => {
    const msg = value.trim() ? '' : tr('Nhập tên task');
    setError(msg);
    return !msg;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!validate(title)) { inputRef.current?.focus(); return; }
    setSaving(true);
    try {
      await createTask({ title: title.trim(), project_id: projectId, status });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="rounded-lg border border-border bg-card p-2">
      <Input
        ref={inputRef}
        controlSize="sm"
        autoFocus
        value={title}
        invalid={!!error}
        onChange={e => setTitle(e.target.value)}
        onBlur={() => { if (title) validate(title); }}
        onKeyDown={e => e.key === 'Escape' && onClose()}
        placeholder={tr('Tên task...')}
        className="w-full"
      />
      {error && <p className="mt-1 text-13 text-destructive">{error}</p>}
      <div className="mt-2 flex gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button type="submit" size="sm" className="flex-1">{tr('Thêm')}</Button>
      </div>
    </form>
  );
}
