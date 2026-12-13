/** "Cài từ link GitHub…": one field, the app's latest release zip is downloaded and checked, then InstallDialog opens. */
import React, { useState } from 'react';
import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, FormField, Input } from '@/components/ui';
import { parseGithubRepo } from '../../../../shared/plugins/pluginCatalog';
import { tr } from '../../../../shared/i18n';
import { useStoreInstall } from './useStoreInstall';

export default function InstallFromGithubDialog({ onClose }: { onClose: () => void }) {
  const { installRepo, busyId } = useStoreInstall();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const validate = (): { owner: string; repo: string } | null => {
    const parsed = parseGithubRepo(value);
    if (!parsed) { setError(tr('Link GitHub chưa đúng. Ví dụ: https://github.com/ten-ban/ung-dung')); return null; }
    setError(null);
    return parsed;
  };

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (loading) return;
    const parsed = validate();
    if (!parsed) return;
    setLoading(true);
    try {
      const err = await installRepo(`${parsed.owner}/${parsed.repo}`);
      if (err) setError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !loading) onClose(); }} size="sm" closeOnOverlay={!loading} closeOnEscape={!loading}>
      <form onSubmit={submit} noValidate>
        <DialogHeader><DialogTitle>{tr('Cài từ link GitHub')}</DialogTitle></DialogHeader>
        <DialogBody>
          <FormField label={tr('Link GitHub của ứng dụng')} hint={tr('Deplao tải gói .zip của bản phát hành mới nhất')} error={error}>
            <Input
              autoFocus
              value={value}
              invalid={!!error}
              placeholder="https://github.com/ten-ban/ung-dung"
              onChange={e => setValue(e.target.value)}
              onBlur={() => { if (value.trim()) validate(); }}
            />
          </FormField>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={loading} onClick={onClose}>{tr('Huỷ')}</Button>
          <Button type="submit" loading={loading} disabled={!!busyId && !loading}>{tr('Tải và kiểm tra')}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
